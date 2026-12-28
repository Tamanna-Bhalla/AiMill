ALTER TABLE quote ADD COLUMN cancel_reason text CHECK (cancel_reason IN ('agent_revoked','limit_lowered'));
UPDATE quote SET cancel_reason='agent_revoked' WHERE cancelled_at IS NOT NULL;
GRANT UPDATE (cancel_reason) ON quote TO shop_app;

CREATE TABLE agent_limit_challenge (
  organization_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  version integer NOT NULL,
  code_hash text PRIMARY KEY,
  order_limit_paise integer NOT NULL CHECK (order_limit_paise>0),
  month_limit_paise integer NOT NULL CHECK (month_limit_paise>=order_limit_paise),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  FOREIGN KEY (organization_id, profile_id, version)
    REFERENCES agent_profile_version (organization_id, profile_id, version)
);
ALTER TABLE agent_limit_challenge ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_agent_limit_challenge ON agent_limit_challenge
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
GRANT SELECT (organization_id,profile_id,version,code_hash,order_limit_paise,month_limit_paise,expires_at,consumed_at),
  INSERT, UPDATE (consumed_at) ON agent_limit_challenge TO shop_app;
