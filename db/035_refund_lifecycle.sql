
ALTER TABLE organization ADD COLUMN return_cost_paise integer NOT NULL DEFAULT 0 CHECK (return_cost_paise>=0);
ALTER TABLE quote ADD COLUMN return_cost_paise integer NOT NULL DEFAULT 0 CHECK (return_cost_paise>=0);

CREATE OR REPLACE VIEW published_offer AS
  SELECT o.id, p.title, p.category, v.label, v.power_w, org.name AS merchant, o.price_paise,
    o.stock, o.pin_min, o.pin_max, o.delivery_paise, o.delivery_days, o.return_policy, o.updated_at, o.stock_as_of,
    org.reliability_score,o.free_delivery_from_paise,org.return_cost_paise
  FROM offer o
  JOIN variant v ON (v.organization_id,v.id)=(o.organization_id,o.variant_id)
  JOIN product p ON (p.organization_id,p.id)=(v.organization_id,v.product_id)
  JOIN organization org ON org.id=o.organization_id
  WHERE org.status='active';

ALTER TABLE order_refund
  ADD COLUMN state text NOT NULL DEFAULT 'sent_to_partner' CHECK (state IN ('requested','approved','sent_to_partner','completed')),
  ADD COLUMN return_request_id uuid UNIQUE REFERENCES return_request,
  ADD COLUMN delivery_credit_paise integer NOT NULL DEFAULT 0 CHECK (delivery_credit_paise BETWEEN 0 AND amount_paise);

UPDATE order_refund SET state='completed' WHERE completed_at IS NOT NULL;
ALTER TABLE order_refund ADD CHECK ((state='completed')=(completed_at IS NOT NULL));
GRANT UPDATE (state) ON order_refund TO shop_app;
CREATE POLICY merchant_order_refund ON order_refund FOR SELECT USING (
  EXISTS (SELECT 1 FROM customer_order o WHERE o.id=order_refund.order_id
    AND o.seller_organization_id=nullif(current_setting('app.org',true),'')::uuid)
);

ALTER TABLE customer_order ADD COLUMN refund_allocated_paise integer NOT NULL DEFAULT 0;
UPDATE customer_order o SET refund_allocated_paise=r.total FROM (
  SELECT order_id,sum(amount_paise)::integer AS total FROM order_refund GROUP BY order_id
) r WHERE r.order_id=o.id;
ALTER TABLE customer_order ADD CONSTRAINT refund_paid_cap CHECK (refund_allocated_paise BETWEEN 0 AND total_paise);

CREATE FUNCTION reserve_order_refund_amount() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    UPDATE public.customer_order SET refund_allocated_paise=refund_allocated_paise+NEW.amount_paise
      WHERE id=NEW.order_id AND organization_id=NEW.organization_id;
  ELSIF TG_OP='DELETE' THEN
    UPDATE public.customer_order SET refund_allocated_paise=refund_allocated_paise-OLD.amount_paise
      WHERE id=OLD.order_id AND organization_id=OLD.organization_id;
  ELSIF (NEW.order_id,NEW.organization_id,NEW.amount_paise) IS DISTINCT FROM (OLD.order_id,OLD.organization_id,OLD.amount_paise) THEN
    RAISE EXCEPTION 'Refund amount and order are immutable' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER lock_refund_total AFTER INSERT OR UPDATE OR DELETE ON order_refund
  FOR EACH ROW EXECUTE FUNCTION reserve_order_refund_amount();

CREATE FUNCTION allocate_cancelled_refund() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.total_paise>NEW.refund_allocated_paise THEN
    INSERT INTO public.order_refund(id,organization_id,order_id,amount_paise,requested_at,state)
      VALUES(gen_random_uuid(),NEW.organization_id,NEW.id,NEW.total_paise-NEW.refund_allocated_paise,NEW.cancelled_at,'approved');
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER order_cancellation_refund AFTER UPDATE OF status ON customer_order
  FOR EACH ROW WHEN (NEW.status='cancelled' AND OLD.status<>NEW.status) EXECUTE FUNCTION allocate_cancelled_refund();

CREATE FUNCTION advance_merchant_refund(target uuid, choice text, actor uuid, request_key text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  item public.order_refund;
  scope uuid := nullif(current_setting('app.org',true),'')::uuid;
  next_state text;
BEGIN
  SELECT r.* INTO item FROM public.order_refund r JOIN public.customer_order o ON o.id=r.order_id
    WHERE r.id=target AND o.seller_organization_id=scope FOR UPDATE OF r;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  next_state := CASE WHEN choice='approve' THEN 'approved' WHEN choice='send' THEN 'sent_to_partner' END;
  IF next_state=item.state THEN RETURN 'OK'; END IF;
  IF (choice='approve' AND item.state='requested') OR (choice='send' AND item.state='approved') THEN
    UPDATE public.order_refund SET state=next_state WHERE id=target;
    INSERT INTO public.audit_event(organization_id,actor_id,action,request_id) VALUES(scope,actor,'refund.' || choice,request_key);
    RETURN 'OK';
  END IF;
  RETURN 'REFUND_STATE';
END
$$;
REVOKE ALL ON FUNCTION advance_merchant_refund(uuid,text,uuid,text),reserve_order_refund_amount(),allocate_cancelled_refund() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION advance_merchant_refund(uuid,text,uuid,text) TO shop_app;
