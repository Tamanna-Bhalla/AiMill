CREATE TABLE agent_profile (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  buyer_id uuid NOT NULL,
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  scopes text[] NOT NULL,
  categories text[] NOT NULL,
  order_limit_paise integer NOT NULL CHECK (order_limit_paise > 0),
  month_limit_paise integer NOT NULL CHECK (month_limit_paise >= order_limit_paise),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  UNIQUE (organization_id, buyer_id, id),
  FOREIGN KEY (organization_id, buyer_id) REFERENCES app_user (organization_id, id)
);
ALTER TABLE agent_profile ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_agent_profile ON agent_profile
  USING (organization_id = nullif(current_setting('app.org', true), '')::uuid);
