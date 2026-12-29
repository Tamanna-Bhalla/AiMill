
CREATE TABLE order_help (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  order_id uuid NOT NULL,
  message text NOT NULL,
  created_at timestamptz NOT NULL,
  resolved_at timestamptz,
  FOREIGN KEY (organization_id,order_id) REFERENCES customer_order (organization_id,id)
);
CREATE INDEX order_help_open ON order_help(order_id,created_at DESC) WHERE resolved_at IS NULL;
ALTER TABLE order_help ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_order_help ON order_help FOR SELECT USING (
  EXISTS (SELECT 1 FROM customer_order o WHERE (o.organization_id,o.id)=(order_help.organization_id,order_help.order_id))
);
CREATE POLICY buyer_order_help_insert ON order_help FOR INSERT WITH CHECK (
  organization_id=nullif(current_setting('app.org',true),'')::uuid
);
GRANT SELECT,INSERT ON order_help TO shop_app;

CREATE FUNCTION buyer_cancel_order(target uuid, actor uuid, request_key text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  current_status text;
  stamp timestamptz := nullif(current_setting('app.now',true),'')::timestamptz;
BEGIN
  SELECT status INTO current_status FROM public.customer_order WHERE id=target AND buyer_id=actor
    AND organization_id=nullif(current_setting('app.org',true),'')::uuid FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF current_status='cancelled' THEN RETURN 'OK'; END IF;
  IF current_status IN ('shipped','delivered') OR EXISTS (SELECT 1 FROM public.shipment WHERE order_id=target)
    THEN RETURN 'RETURN_INSTEAD'; END IF;
  IF public.cancel_unshipped_order(target,'buyer_requested',stamp,actor,request_key) THEN RETURN 'OK'; END IF;
  RETURN 'ORDER_STATE';
END
$$;
REVOKE ALL ON FUNCTION buyer_cancel_order(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION buyer_cancel_order(uuid,uuid,text) TO shop_app;
