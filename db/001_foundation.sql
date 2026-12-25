CREATE EXTENSION IF NOT EXISTS citext;
CREATE TABLE organization(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
 status text NOT NULL DEFAULT 'active' CHECK(status IN('active','suspended','closed')));
CREATE TABLE app_user(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organization,
 email citext NOT NULL UNIQUE, full_name text NOT NULL, password_hash text NOT NULL,
 roles text[] NOT NULL CHECK(cardinality(roles)>0));
CREATE TABLE session(token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES app_user, csrf text NOT NULL, expires_at timestamptz NOT NULL);
CREATE TABLE audit_event(id bigserial PRIMARY KEY, organization_id uuid NOT NULL, actor_id uuid NOT NULL,
 action text NOT NULL, request_id text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE app_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant ON app_user USING(organization_id=nullif(current_setting('app.org',true),'')::uuid);
CREATE POLICY tenant ON audit_event USING(organization_id=nullif(current_setting('app.org',true),'')::uuid);
-- Sign-in happens before the tenant is known, so it uses narrow definer functions.
CREATE FUNCTION login_lookup(e citext) RETURNS SETOF app_user LANGUAGE sql SECURITY DEFINER SET search_path=public
 AS 'SELECT * FROM app_user WHERE email=e';
CREATE FUNCTION session_lookup(h text) RETURNS TABLE(user_id uuid,organization_id uuid,full_name text,roles text[],csrf text)
 LANGUAGE sql SECURITY DEFINER SET search_path=public AS
 'SELECT u.id,u.organization_id,u.full_name,u.roles,s.csrf FROM session s JOIN app_user u ON u.id=s.user_id
  JOIN organization o ON o.id=u.organization_id WHERE s.token_hash=h AND s.expires_at>now() AND o.status=''active''';
CREATE ROLE shop_app LOGIN PASSWORD 'change_me';
GRANT SELECT ON organization,app_user TO shop_app;
GRANT SELECT,INSERT,DELETE ON session TO shop_app;
GRANT SELECT,INSERT ON audit_event TO shop_app;
GRANT USAGE ON SEQUENCE audit_event_id_seq TO shop_app;
