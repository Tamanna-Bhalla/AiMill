ALTER TABLE offer ADD COLUMN free_delivery_from_paise integer CHECK (free_delivery_from_paise > 0);
ALTER TABLE quote ADD COLUMN free_delivery_from_paise integer CHECK (free_delivery_from_paise > 0);
ALTER TABLE quote ADD COLUMN delivery_rule_paise integer;
UPDATE quote SET delivery_rule_paise=delivery_paise;
ALTER TABLE quote ALTER COLUMN delivery_rule_paise SET NOT NULL;

CREATE OR REPLACE VIEW published_offer AS
  SELECT o.id, p.title, p.category, v.label, v.power_w, org.name AS merchant, o.price_paise,
    o.stock, o.pin_min, o.pin_max, o.delivery_paise, o.delivery_days, o.return_policy, o.updated_at, o.stock_as_of,
    org.reliability_score,o.free_delivery_from_paise
  FROM offer o
  JOIN variant v ON (v.organization_id, v.id) = (o.organization_id, o.variant_id)
  JOIN product p ON (p.organization_id, p.id) = (v.organization_id, v.product_id)
  JOIN organization org ON org.id = o.organization_id
  WHERE org.status = 'active';

CREATE OR REPLACE FUNCTION complete_order(target_quote uuid, event_id uuid, as_of timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  q public.quote%ROWTYPE;
  seller uuid;
  order_id uuid;
BEGIN
  SELECT * INTO q FROM public.quote
    WHERE id=target_quote AND organization_id=nullif(current_setting('app.org',true),'')::uuid FOR UPDATE;
  IF NOT FOUND OR q.approved_at IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.payment_event e WHERE e.id=event_id AND e.quote_id=q.id
      AND e.organization_id=q.organization_id AND e.amount_paise=q.total_paise AND e.status='paid'
  ) THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='PAYMENT_NOT_APPROVED';
  END IF;
  SELECT id INTO order_id FROM public.customer_order WHERE quote_id=q.id;
  IF FOUND THEN RETURN order_id; END IF;
  IF q.expires_at<=as_of OR q.expired_at IS NOT NULL OR q.superseded_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='QUOTE_EXPIRED';
  END IF;
  UPDATE public.offer o SET stock=o.stock-q.quantity, stock_changed_at=greatest(o.stock_changed_at,as_of)
    WHERE o.id=q.offer_id AND o.stock>=q.quantity AND q.pin BETWEEN o.pin_min AND o.pin_max
      AND o.price_paise=q.unit_price_paise AND o.delivery_paise=q.delivery_rule_paise
      AND o.free_delivery_from_paise IS NOT DISTINCT FROM q.free_delivery_from_paise
      AND EXISTS (SELECT 1 FROM public.organization org WHERE org.id=o.organization_id AND org.status='active')
    RETURNING o.organization_id INTO seller;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='OFFER_CHANGED';
  END IF;
  INSERT INTO public.customer_order (organization_id,seller_organization_id,quote_id,buyer_id,agent_id,title,
    merchant,quantity,total_paise,arrival_date,created_at)
    VALUES (q.organization_id,seller,q.id,q.buyer_id,q.agent_id,q.title,q.merchant,q.quantity,q.total_paise,q.arrival_date,as_of)
    RETURNING id INTO order_id;
  RETURN order_id;
END;
$$;
