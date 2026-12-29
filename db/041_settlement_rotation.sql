
CREATE TABLE merchant_settlement_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES merchant_profile,
  partner_token text NOT NULL,
  fingerprint text NOT NULL,
  verified_at timestamptz NOT NULL,
  effective_at timestamptz NOT NULL CHECK (effective_at>=verified_at),
  UNIQUE (organization_id,fingerprint)
);
CREATE INDEX settlement_effective ON merchant_settlement_account(organization_id,effective_at DESC,id);
ALTER TABLE merchant_settlement_account ENABLE ROW LEVEL SECURITY;
CREATE POLICY settlement_owner ON merchant_settlement_account
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
GRANT SELECT (id,organization_id,fingerprint,verified_at,effective_at), INSERT ON merchant_settlement_account TO shop_app;
