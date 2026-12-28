CREATE TABLE order_refund (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organization,
  order_id uuid NOT NULL,
  amount_paise integer NOT NULL CHECK (amount_paise>0),
  requested_at timestamptz NOT NULL,
  completed_at timestamptz,
  FOREIGN KEY (organization_id,order_id) REFERENCES customer_order (organization_id,id)
);
CREATE INDEX order_refund_order ON order_refund (organization_id,order_id);
ALTER TABLE order_refund ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_order_refund ON order_refund
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE (completed_at) ON order_refund TO shop_app;

CREATE FUNCTION refund_owner(target_order uuid) RETURNS uuid
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT organization_id FROM public.customer_order WHERE id=target_order
$$;
REVOKE ALL ON FUNCTION refund_owner(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION refund_owner(uuid) TO shop_app;
