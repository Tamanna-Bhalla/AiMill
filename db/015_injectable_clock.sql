DROP FUNCTION session_lookup(text);
CREATE FUNCTION session_lookup(h text, as_of timestamptz)
RETURNS TABLE(user_id uuid,organization_id uuid,full_name text,roles text[],csrf text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT u.id,u.organization_id,u.full_name,u.roles,s.csrf
  FROM public.session s JOIN public.app_user u ON (u.organization_id,u.id)=(s.organization_id,s.user_id)
  JOIN public.organization o ON o.id=u.organization_id
  WHERE s.token_hash=h AND s.expires_at>as_of AND o.status='active'
$$;
REVOKE ALL ON FUNCTION session_lookup(text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION session_lookup(text,timestamptz) TO shop_app;

DROP FUNCTION take_login_attempt(citext,inet);
CREATE FUNCTION take_login_attempt(e citext, address inet, as_of timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  scope uuid := '00000000-0000-0000-0000-000000000000';
BEGIN
  DELETE FROM public.login_attempt WHERE expires_at<=as_of;
  INSERT INTO public.login_attempt AS attempt (organization_id,email,ip,failures,expires_at)
    VALUES (scope,e,address,1,as_of+interval '15 minutes')
  ON CONFLICT (organization_id,email,ip) DO UPDATE
    SET failures=CASE WHEN attempt.expires_at<=as_of THEN 1 ELSE attempt.failures+1 END,
        expires_at=as_of+interval '15 minutes'
    WHERE attempt.expires_at<=as_of OR attempt.failures<5;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION take_login_attempt(citext,inet,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION take_login_attempt(citext,inet,timestamptz) TO shop_app;

ALTER TABLE audit_event ALTER COLUMN occurred_at SET DEFAULT
  coalesce(nullif(current_setting('app.now',true),'')::timestamptz,now());
ALTER TABLE agent_profile_version ALTER COLUMN recorded_at SET DEFAULT
  coalesce(nullif(current_setting('app.now',true),'')::timestamptz,now());
