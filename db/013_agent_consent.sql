CREATE TABLE agent_consent (
  organization_id uuid NOT NULL,
  buyer_id uuid NOT NULL,
  profile_id uuid NOT NULL UNIQUE,
  agent_key text NOT NULL,
  agent_name text NOT NULL,
  developer text NOT NULL,
  notice_version text NOT NULL,
  notice_text text NOT NULL,
  accepted_at timestamptz NOT NULL,
  FOREIGN KEY (organization_id,buyer_id,profile_id) REFERENCES agent_profile (organization_id,buyer_id,id)
);
CREATE INDEX agent_consent_buyer ON agent_consent (organization_id,buyer_id,agent_key);
ALTER TABLE agent_consent ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_agent_consent ON agent_consent
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
GRANT SELECT, INSERT ON agent_consent TO shop_app;
