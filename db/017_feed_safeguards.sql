ALTER TABLE offer ADD COLUMN feed_source text NOT NULL DEFAULT 'direct';
ALTER TABLE feed_run DROP CONSTRAINT feed_run_organization_id_fingerprint_key;
ALTER TABLE feed_run
  ADD UNIQUE (organization_id,id),
  ADD COLUMN run_number bigint GENERATED ALWAYS AS IDENTITY,
  ADD COLUMN source_key text NOT NULL DEFAULT 'direct',
  ADD COLUMN status text NOT NULL DEFAULT 'published' CHECK (status IN ('published','stopped','test','failed')),
  ADD COLUMN started_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN checked_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN raw_file bytea;
UPDATE feed_run SET started_at=to_timestamp((result->>'snapshot_time')::double precision/1000),
  checked_at=to_timestamp((result->>'snapshot_time')::double precision/1000)
WHERE (result->>'snapshot_time')::double precision>0;
CREATE INDEX feed_run_source_order ON feed_run (organization_id,source_key,run_number DESC);

CREATE TABLE feed_price_hold (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  run_id uuid NOT NULL,
  sku text NOT NULL,
  base_price_paise integer NOT NULL,
  candidate jsonb NOT NULL,
  confirmed_at timestamptz,
  FOREIGN KEY (organization_id,run_id) REFERENCES feed_run (organization_id,id)
);
CREATE INDEX feed_price_hold_run ON feed_price_hold (organization_id,run_id) WHERE confirmed_at IS NULL;
ALTER TABLE feed_price_hold ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_feed_price_hold ON feed_price_hold
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE (confirmed_at) ON feed_price_hold TO shop_app;
