ALTER TABLE agent_profile ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0);
ALTER TABLE agent_profile ADD UNIQUE (organization_id, id);

CREATE TABLE agent_profile_version (
  organization_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  name text NOT NULL,
  scopes text[] NOT NULL,
  categories text[] NOT NULL,
  order_limit_paise integer NOT NULL,
  month_limit_paise integer NOT NULL,
  expires_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, profile_id, version),
  FOREIGN KEY (organization_id, profile_id) REFERENCES agent_profile (organization_id, id)
);
INSERT INTO agent_profile_version (organization_id, profile_id, version, name, scopes, categories,
  order_limit_paise, month_limit_paise, expires_at)
SELECT organization_id, id, version, name, scopes, categories, order_limit_paise, month_limit_paise, expires_at
FROM agent_profile;

CREATE FUNCTION bump_agent_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.name, NEW.scopes, NEW.categories, NEW.order_limit_paise, NEW.month_limit_paise, NEW.expires_at)
    IS DISTINCT FROM
    (OLD.name, OLD.scopes, OLD.categories, OLD.order_limit_paise, OLD.month_limit_paise, OLD.expires_at) THEN
    NEW.version := OLD.version + 1;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bump_agent_version BEFORE UPDATE ON agent_profile
FOR EACH ROW EXECUTE FUNCTION bump_agent_version();

CREATE FUNCTION snapshot_agent_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.version <> OLD.version THEN
    INSERT INTO public.agent_profile_version (organization_id, profile_id, version, name, scopes, categories,
      order_limit_paise, month_limit_paise, expires_at)
    VALUES (NEW.organization_id, NEW.id, NEW.version, NEW.name, NEW.scopes, NEW.categories,
      NEW.order_limit_paise, NEW.month_limit_paise, NEW.expires_at);
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER snapshot_agent_version AFTER INSERT OR UPDATE ON agent_profile
FOR EACH ROW EXECUTE FUNCTION snapshot_agent_version();
REVOKE ALL ON FUNCTION bump_agent_version(), snapshot_agent_version() FROM PUBLIC;

CREATE TABLE agent_token (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '30 minutes'),
  FOREIGN KEY (organization_id, profile_id) REFERENCES agent_profile (organization_id, id)
);
CREATE INDEX agent_token_profile ON agent_token (organization_id, profile_id) WHERE revoked_at IS NULL;

CREATE TABLE agent_spend (
  organization_id uuid NOT NULL,
  profile_id uuid NOT NULL,
  quote_id uuid NOT NULL,
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  state text NOT NULL CHECK (state IN ('open','spent','released')),
  opened_at timestamptz NOT NULL,
  closed_at timestamptz,
  CHECK ((state = 'open') = (closed_at IS NULL)),
  PRIMARY KEY (organization_id, quote_id),
  FOREIGN KEY (organization_id, profile_id) REFERENCES agent_profile (organization_id, id),
  FOREIGN KEY (organization_id, quote_id) REFERENCES quote (organization_id, id)
);
CREATE INDEX agent_spend_profile ON agent_spend (organization_id, profile_id, state);

ALTER TABLE agent_profile_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_token ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_spend ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_agent_profile_version ON agent_profile_version
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
CREATE POLICY tenant_agent_token ON agent_token
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
CREATE POLICY tenant_agent_spend ON agent_spend
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);

GRANT SELECT (version), INSERT (organization_id,buyer_id,name,scopes,categories,order_limit_paise,month_limit_paise,expires_at),
  UPDATE (name,scopes,categories,order_limit_paise,month_limit_paise,expires_at) ON agent_profile TO shop_app;
GRANT SELECT ON agent_profile_version TO shop_app;
GRANT SELECT (id,organization_id,profile_id,issued_at,expires_at,revoked_at),
  INSERT (organization_id,profile_id,token_hash,issued_at,expires_at), UPDATE (revoked_at) ON agent_token TO shop_app;
GRANT SELECT, INSERT, UPDATE (state,closed_at) ON agent_spend TO shop_app;

-- Long-lived pre-lifecycle credentials are ended at upgrade.
DROP FUNCTION agent_identity(text,timestamptz);
ALTER TABLE agent_profile DROP COLUMN token_hash;
CREATE FUNCTION agent_identity(h text, as_of timestamptz)
RETURNS TABLE (id uuid, organization_id uuid, buyer_id uuid, token_id uuid)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT a.id, a.organization_id, a.buyer_id, t.id FROM public.agent_token t
  JOIN public.agent_profile a ON (a.organization_id,a.id)=(t.organization_id,t.profile_id)
  JOIN public.organization o ON o.id=a.organization_id
  JOIN public.app_user u ON (u.organization_id,u.id)=(a.organization_id,a.buyer_id)
  WHERE t.token_hash=h AND t.issued_at<=as_of AND t.expires_at>as_of AND t.revoked_at IS NULL
    AND a.revoked_at IS NULL AND a.expires_at>as_of AND o.status='active' AND 'consumer'=ANY(u.roles)
$$;
REVOKE ALL ON FUNCTION agent_identity(text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION agent_identity(text,timestamptz) TO shop_app;
