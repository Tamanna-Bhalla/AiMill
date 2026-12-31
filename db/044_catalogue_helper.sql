
CREATE TABLE catalogue_suggestion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  offer_id uuid NOT NULL,
  source_hash text NOT NULL,
  power_w integer NOT NULL CHECK (power_w BETWEEN 1 AND 10000),
  evidence text NOT NULL CHECK (length(evidence) BETWEEN 1 AND 200),
  state text NOT NULL DEFAULT 'suggested' CHECK (state IN ('suggested','confirmed')),
  created_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  CHECK ((state='confirmed')=(confirmed_at IS NOT NULL)),
  UNIQUE (organization_id,offer_id),
  FOREIGN KEY (organization_id,offer_id) REFERENCES offer(organization_id,id)
);
ALTER TABLE catalogue_suggestion ENABLE ROW LEVEL SECURITY;
CREATE POLICY catalogue_suggestion_tenant ON catalogue_suggestion USING (
  organization_id=nullif(current_setting('app.org',true),'')::uuid
);
GRANT SELECT,INSERT,UPDATE ON catalogue_suggestion TO shop_app;
