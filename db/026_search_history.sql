CREATE TABLE search_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  query text,
  filters jsonb NOT NULL,
  ranking_version text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (organization_id,id)
);
CREATE TABLE search_result (
  organization_id uuid NOT NULL,
  search_id uuid NOT NULL,
  position integer NOT NULL CHECK (position>0),
  offer_id uuid NOT NULL,
  score numeric(4,1) NOT NULL,
  score_parts jsonb NOT NULL,
  PRIMARY KEY(organization_id,search_id,position),
  FOREIGN KEY(organization_id,search_id) REFERENCES search_session(organization_id,id)
);
ALTER TABLE search_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE search_result ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_search_session ON search_session USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
CREATE POLICY tenant_search_result ON search_result USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
GRANT INSERT ON search_session,search_result TO shop_app;
