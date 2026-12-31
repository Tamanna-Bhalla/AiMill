CREATE TABLE payment_exception (
  event_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organization,
  quote_id uuid NOT NULL,
  expected_paise integer NOT NULL CHECK (expected_paise>0),
  received_paise integer NOT NULL CHECK (received_paise>0 AND received_paise<>expected_paise),
  detected_at timestamptz NOT NULL,
  FOREIGN KEY (organization_id,quote_id) REFERENCES quote(organization_id,id)
);
ALTER TABLE payment_exception ENABLE ROW LEVEL SECURITY;
CREATE POLICY payment_exception_tenant ON payment_exception FOR INSERT WITH CHECK (
  organization_id=nullif(current_setting('app.org',true),'')::uuid
);
GRANT INSERT ON payment_exception TO shop_app;

CREATE FUNCTION ops_payment_exceptions() RETURNS TABLE(event_id uuid,quote_id uuid,
  expected_paise integer,received_paise integer,detected_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT e.event_id,e.quote_id,e.expected_paise,e.received_paise,e.detected_at
  FROM public.payment_exception e WHERE public.session_is_operator()
  ORDER BY e.detected_at DESC,e.event_id LIMIT 100
$$;
REVOKE ALL ON FUNCTION ops_payment_exceptions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_payment_exceptions() TO shop_app;
