
CREATE FUNCTION order_acceptance_deadline(placed_at timestamptz) RETURNS timestamptz
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  cursor_at timestamp := placed_at AT TIME ZONE 'Asia/Kolkata';
  closes_at timestamp;
  remaining interval := interval '4 hours';
BEGIN
  LOOP
    closes_at := date_trunc('day',cursor_at)+interval '18 hours';
    IF extract(isodow FROM cursor_at)<6 AND cursor_at<closes_at THEN
      cursor_at := greatest(cursor_at,date_trunc('day',cursor_at)+interval '9 hours');
      IF closes_at-cursor_at>=remaining THEN RETURN (cursor_at+remaining) AT TIME ZONE 'Asia/Kolkata'; END IF;
      remaining := remaining-(closes_at-cursor_at);
    END IF;
    cursor_at := date_trunc('day',cursor_at)+interval '1 day';
  END LOOP;
END
$$;

ALTER TABLE customer_order DROP CONSTRAINT customer_order_status_check;
ALTER TABLE customer_order ADD CHECK (status IN ('placed','accepted','packed','shipped','delivered','cancelled'));
ALTER TABLE customer_order
  ADD COLUMN accept_by timestamptz GENERATED ALWAYS AS (order_acceptance_deadline(created_at)) STORED,
  ADD COLUMN accepted_at timestamptz,
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancel_reason text,
  ADD COLUMN buyer_notice text;
CREATE INDEX customer_order_acceptance_due ON customer_order (accept_by,id) WHERE status='placed';
CREATE INDEX customer_order_merchant_promise ON customer_order (seller_organization_id,arrival_date,id);

CREATE FUNCTION merchant_accept_order(target uuid, actor uuid, request_key text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  current_order public.customer_order;
  scope uuid := nullif(current_setting('app.org',true),'')::uuid;
  stamp timestamptz := nullif(current_setting('app.now',true),'')::timestamptz;
BEGIN
  SELECT * INTO current_order FROM public.customer_order WHERE id=target AND seller_organization_id=scope FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF current_order.status='accepted' THEN RETURN 'OK'; END IF;
  IF current_order.status<>'placed' OR stamp IS NULL THEN RETURN 'ORDER_STATE'; END IF;
  IF stamp>=current_order.accept_by THEN RETURN 'ACCEPTANCE_EXPIRED'; END IF;
  UPDATE public.customer_order SET status='accepted',accepted_at=stamp WHERE id=target;
  INSERT INTO public.audit_event(organization_id,actor_id,action,request_id,occurred_at)
    VALUES(scope,actor,'order.accept',request_key,stamp);
  RETURN 'OK';
END
$$;

-- The caller holds the order lock and has checked ownership and the shipping state.
CREATE FUNCTION cancel_unshipped_order(target uuid, reason text, stamp timestamptz, actor uuid, request_key text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  current_order public.customer_order;
BEGIN
  UPDATE public.customer_order SET status='cancelled',cancelled_at=stamp,cancel_reason=reason,
    buyer_notice=CASE WHEN reason='acceptance_timeout' THEN 'The merchant did not accept in time. We cancelled your order.'
      ELSE 'Your order was cancelled.' END
  WHERE id=target AND status IN ('placed','accepted','packed') RETURNING * INTO current_order;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.offer f SET stock=f.stock+current_order.quantity,stock_changed_at=greatest(f.stock_changed_at,stamp)
    FROM public.quote q WHERE q.id=current_order.quote_id AND f.id=q.offer_id
      AND f.organization_id=current_order.seller_organization_id;
  INSERT INTO public.audit_event(organization_id,actor_id,action,request_id,occurred_at)
    VALUES(current_order.organization_id,actor,'order.cancel.' || reason,request_key,stamp);
  RETURN true;
END
$$;

CREATE FUNCTION expire_unaccepted_orders(stamp timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  target uuid;
  affected integer := 0;
BEGIN
  FOR target IN SELECT id FROM public.customer_order
    WHERE status='placed' AND accept_by<=stamp ORDER BY accept_by,id LIMIT 100 FOR UPDATE SKIP LOCKED
  LOOP
    IF public.cancel_unshipped_order(target,'acceptance_timeout',stamp,
        '00000000-0000-0000-0000-000000000000','fulfilment:' || target) THEN affected := affected+1; END IF;
  END LOOP;
  RETURN affected;
END
$$;

REVOKE ALL ON FUNCTION merchant_accept_order(uuid,uuid,text),cancel_unshipped_order(uuid,text,timestamptz,uuid,text),
  expire_unaccepted_orders(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION merchant_accept_order(uuid,uuid,text),expire_unaccepted_orders(timestamptz) TO shop_app;
