CREATE TABLE agent_call (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  profile_version integer NOT NULL,
  trace_id text NOT NULL,
  tool text NOT NULL,
  started_at timestamptz NOT NULL,
  request_key text,
  fingerprint text,
  admitted boolean NOT NULL,
  canonical boolean NOT NULL,
  status integer NOT NULL CHECK (status BETWEEN 200 AND 599),
  outcome_code text,
  response jsonb,
  CHECK (NOT canonical OR (request_key IS NOT NULL AND fingerprint IS NOT NULL AND response IS NOT NULL)),
  FOREIGN KEY (organization_id, profile_id, profile_version)
    REFERENCES agent_profile_version (organization_id, profile_id, version)
);
CREATE UNIQUE INDEX agent_call_canonical ON agent_call (organization_id, profile_id, request_key) WHERE canonical;
CREATE INDEX agent_call_rate ON agent_call (organization_id, profile_id, started_at) WHERE admitted;
ALTER TABLE agent_call ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_agent_call ON agent_call
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
GRANT SELECT, INSERT ON agent_call TO shop_app;
