CREATE TABLE merchant_stock_key (
  organization_id uuid PRIMARY KEY REFERENCES organization,
  public_key text NOT NULL,
  registered_at timestamptz NOT NULL
);
ALTER TABLE merchant_stock_key ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_merchant_stock_key ON merchant_stock_key
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
GRANT SELECT (organization_id), INSERT, UPDATE (public_key,registered_at) ON merchant_stock_key TO shop_app;

CREATE FUNCTION active_stock_key(target_org uuid) RETURNS text
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT k.public_key FROM public.merchant_stock_key k JOIN public.organization o ON o.id=k.organization_id
  WHERE k.organization_id=target_org AND o.status='active'
$$;
REVOKE ALL ON FUNCTION active_stock_key(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION active_stock_key(uuid) TO shop_app;
