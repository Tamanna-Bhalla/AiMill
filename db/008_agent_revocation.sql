ALTER TABLE quote ADD COLUMN cancelled_at timestamptz;
ALTER TABLE quote ADD CHECK (cancelled_at IS NULL OR cancelled_at IS NOT DISTINCT FROM superseded_at);
GRANT UPDATE (cancelled_at) ON quote TO shop_app;
