CREATE TABLE merchant_feed (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  name text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('full','delta')),
  sample bytea NOT NULL,
  remote_url text,
  default_pin_codes text,
  mapping jsonb,
  tested boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused')),
  schedule_minutes integer NOT NULL CHECK (schedule_minutes BETWEEN 5 AND 10080),
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count BETWEEN 0 AND 3),
  next_run_at timestamptz,
  last_checked_at timestamptz,
  created_at timestamptz NOT NULL
);
CREATE INDEX merchant_feed_due ON merchant_feed (next_run_at,id) WHERE status='active';
ALTER TABLE merchant_feed ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_merchant_feed ON merchant_feed
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
GRANT SELECT, INSERT, UPDATE ON merchant_feed TO shop_app;

CREATE FUNCTION due_merchant_feeds(as_of timestamptz)
RETURNS TABLE (organization_id uuid,id uuid)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT f.organization_id,f.id FROM public.merchant_feed f
  JOIN public.organization o ON o.id=f.organization_id
  WHERE f.status='active' AND f.next_run_at<=as_of AND o.status='active'
  ORDER BY f.next_run_at,f.id LIMIT 20
$$;
REVOKE ALL ON FUNCTION due_merchant_feeds(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION due_merchant_feeds(timestamptz) TO shop_app;
