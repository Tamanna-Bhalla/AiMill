ALTER TABLE organization ADD COLUMN organization_id uuid GENERATED ALWAYS AS (id) STORED;
ALTER TABLE organization ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_organization ON organization
  FOR SELECT USING (organization_id = nullif(current_setting('app.org', true), '')::uuid);

ALTER TABLE app_user ADD UNIQUE (organization_id, id);
ALTER TABLE session ADD COLUMN organization_id uuid;
UPDATE session s SET organization_id = u.organization_id FROM app_user u WHERE u.id = s.user_id;
ALTER TABLE session ALTER COLUMN organization_id SET NOT NULL;
ALTER TABLE session DROP CONSTRAINT session_user_id_fkey;
ALTER TABLE session ADD FOREIGN KEY (organization_id, user_id) REFERENCES app_user (organization_id, id);
ALTER TABLE session ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_session ON session
  USING (organization_id = nullif(current_setting('app.org', true), '')::uuid);

REVOKE ALL ON organization, session FROM shop_app;
GRANT SELECT (token_hash), INSERT (token_hash, user_id, organization_id, csrf, expires_at), DELETE ON session TO shop_app;

CREATE OR REPLACE FUNCTION login_lookup(e citext) RETURNS SETOF app_user
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS 'SELECT u.* FROM public.app_user u JOIN public.organization o ON o.id = u.organization_id
    WHERE u.email = e AND o.status = ''active''';

ALTER FUNCTION session_lookup(text) SET search_path = pg_catalog, public, pg_temp;
REVOKE ALL ON FUNCTION login_lookup(citext), session_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION login_lookup(citext), session_lookup(text) TO shop_app;

-- Sign-in needs a shared pre-authentication scope even for unknown emails.
CREATE TABLE login_attempt (
  organization_id uuid NOT NULL,
  email citext NOT NULL,
  ip inet NOT NULL,
  failures integer NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (organization_id, email, ip)
);
CREATE INDEX login_attempt_expiry ON login_attempt (expires_at);
ALTER TABLE login_attempt ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION take_login_attempt(e citext, address inet) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  cutoff timestamptz := clock_timestamp();
  scope uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  DELETE FROM public.login_attempt WHERE expires_at <= cutoff;
  INSERT INTO public.login_attempt AS attempt (organization_id, email, ip, failures, expires_at)
    VALUES (scope, e, address, 1, cutoff + interval '15 minutes')
  ON CONFLICT (organization_id, email, ip) DO UPDATE
    SET failures = CASE WHEN attempt.expires_at <= cutoff THEN 1 ELSE attempt.failures + 1 END,
        expires_at = cutoff + interval '15 minutes'
    WHERE attempt.expires_at <= cutoff OR attempt.failures < 5;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION clear_login_attempt(e citext, address inet) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS 'DELETE FROM public.login_attempt
    WHERE organization_id = ''00000000-0000-0000-0000-000000000000'' AND email = e AND ip = address';

REVOKE ALL ON FUNCTION take_login_attempt(citext, inet), clear_login_attempt(citext, inet) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION take_login_attempt(citext, inet), clear_login_attempt(citext, inet) TO shop_app;
