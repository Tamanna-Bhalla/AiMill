CREATE TABLE ai_call (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  request_id text NOT NULL,
  task text NOT NULL,
  prompt_version text NOT NULL,
  result text NOT NULL CHECK (result IN ('valid','invalid','unavailable','timeout')),
  latency_ms integer NOT NULL CHECK (latency_ms>=0),
  validation jsonb NOT NULL,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX ai_call_tenant_time ON ai_call (organization_id,occurred_at);
ALTER TABLE ai_call ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_ai_call ON ai_call
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
GRANT INSERT ON ai_call TO shop_app;
