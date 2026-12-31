
ALTER TABLE audit_event ADD COLUMN note text;
ALTER TABLE order_help ADD COLUMN resolution_note text;
ALTER TABLE merchant_profile ADD COLUMN operator_paused_at timestamptz;
ALTER TABLE agent_profile ADD COLUMN operator_stopped_at timestamptz
  CHECK (operator_stopped_at IS NULL OR operator_stopped_at IS NOT DISTINCT FROM revoked_at);
GRANT SELECT (operator_stopped_at) ON agent_profile TO shop_app;

CREATE TABLE ops_agent_stop (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  actor_id uuid NOT NULL,
  agent_key text UNIQUE,
  profile_id uuid UNIQUE REFERENCES agent_profile,
  note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 2000),
  stopped_at timestamptz NOT NULL,
  CHECK (num_nonnulls(agent_key,profile_id)=1),
  FOREIGN KEY (organization_id,actor_id) REFERENCES app_user(organization_id,id)
);
ALTER TABLE ops_agent_stop ENABLE ROW LEVEL SECURITY;
CREATE POLICY ops_stop_tenant ON ops_agent_stop USING (
  organization_id=nullif(current_setting('app.org',true),'')::uuid
);
CREATE INDEX agent_call_ops_profile_time ON agent_call(profile_id,started_at DESC);

-- The same cancellation rules apply when a buyer revokes access, reduces a limit or an operator stops an agent.
CREATE FUNCTION cancel_pending_agent_requests(target uuid,stamp timestamptz,reason text,subset uuid[])
RETURNS TABLE(id uuid,title text,requested boolean)
LANGUAGE sql SET search_path=pg_catalog,public,pg_temp AS $$
  WITH cancelled AS (
    UPDATE public.quote q SET cancelled_at=stamp,superseded_at=stamp,cancel_reason=reason
    WHERE q.agent_id=target AND q.superseded_at IS NULL AND q.expires_at>stamp
      AND q.expired_at IS NULL AND (subset IS NULL OR q.id=ANY(subset))
      AND NOT EXISTS (SELECT 1 FROM public.customer_order o WHERE o.quote_id=q.id)
    RETURNING q.id,q.title,q.requested_at IS NOT NULL AS requested
  ), released AS (
    UPDATE public.agent_spend s SET state='released',closed_at=stamp WHERE s.profile_id=target AND s.state='open'
      AND (subset IS NULL OR s.quote_id IN (SELECT c.id FROM cancelled c))
  )
  SELECT c.id,c.title,c.requested FROM cancelled c
$$;

CREATE FUNCTION revoke_agent_access(target uuid,stamp timestamptz)
RETURNS TABLE(id uuid,title text,requested boolean)
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  UPDATE public.agent_profile p SET revoked_at=stamp WHERE p.id=target AND p.revoked_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.agent_token t SET revoked_at=stamp WHERE t.profile_id=target AND t.revoked_at IS NULL;
  RETURN QUERY SELECT * FROM public.cancel_pending_agent_requests(target,stamp,'agent_revoked',NULL);
END
$$;

CREATE FUNCTION registered_agent_stopped(key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS(SELECT 1 FROM public.ops_agent_stop s WHERE s.agent_key=key)
$$;

CREATE FUNCTION ops_stop_agent(key text,target uuid,reason text,trace text)
RETURNS TABLE(code text,stopped_profiles integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  scope uuid := nullif(current_setting('app.org',true),'')::uuid;
  actor uuid := nullif(current_setting('app.actor',true),'')::uuid;
  stamp timestamptz := nullif(current_setting('app.now',true),'')::timestamptz;
  profile uuid;
  affected integer := 0;
BEGIN
  IF NOT public.session_is_operator() THEN RETURN QUERY SELECT 'NOT_FOUND',0; RETURN; END IF;
  IF NOT coalesce(length(btrim(reason)),0) BETWEEN 1 AND 2000 THEN
    RETURN QUERY SELECT 'NOTE_REQUIRED',0; RETURN;
  END IF;
  IF num_nonnulls(key,target)<>1 THEN RETURN QUERY SELECT 'NOT_FOUND',0; RETURN; END IF;
  IF key IS NOT NULL THEN
    -- Connection uses the shared form of this lock before recording consent.
    PERFORM pg_advisory_xact_lock(hashtextextended(key,7));
    IF NOT EXISTS(SELECT 1 FROM public.agent_consent c WHERE c.agent_key=key) THEN
      RETURN QUERY SELECT 'NOT_FOUND',0; RETURN;
    END IF;
  ELSIF NOT EXISTS(SELECT 1 FROM public.agent_profile p WHERE p.id=target) THEN
    RETURN QUERY SELECT 'NOT_FOUND',0; RETURN;
  END IF;
  INSERT INTO public.ops_agent_stop(organization_id,actor_id,agent_key,profile_id,note,stopped_at)
    VALUES(scope,actor,key,target,btrim(reason),stamp) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN QUERY SELECT 'OK',0; RETURN; END IF;

  FOR profile IN
    SELECT p.id FROM public.agent_profile p WHERE p.revoked_at IS NULL AND (
      p.id=target OR EXISTS(SELECT 1 FROM public.agent_consent c WHERE c.profile_id=p.id AND c.agent_key=key)
    ) ORDER BY p.id FOR UPDATE
  LOOP
    PERFORM public.revoke_agent_access(profile,stamp);
    UPDATE public.agent_profile p SET operator_stopped_at=stamp WHERE p.id=profile;
    affected := affected+1;
  END LOOP;
  INSERT INTO public.audit_event(organization_id,actor_id,action,request_id,note)
    VALUES(scope,actor,'ops.agent.stop',trace,btrim(reason));
  RETURN QUERY SELECT 'OK',affected;
END
$$;

CREATE FUNCTION ops_agent_overview(stamp timestamptz)
RETURNS TABLE(agent_key text,profile_id uuid,name text,developer text,profiles integer,
  active_profiles integer,calls integer,refusals integer,stopped_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  WITH counts AS (
    SELECT l.profile_id,count(*)::int AS calls,count(*) FILTER (WHERE l.status>=400)::int AS refusals
    FROM public.agent_call l WHERE l.started_at>stamp-interval '24 hours' AND l.started_at<=stamp GROUP BY l.profile_id
  ), source AS (
    SELECT p.id,p.name,p.revoked_at,p.expires_at,c.agent_key,c.agent_name,c.developer,
      coalesce(a.calls,0) AS calls,coalesce(a.refusals,0) AS refusals
    FROM public.agent_profile p LEFT JOIN public.agent_consent c ON c.profile_id=p.id
    LEFT JOIN counts a ON a.profile_id=p.id WHERE public.session_is_operator()
  ), combined AS (
    SELECT s.agent_key,NULL::uuid AS profile_id,max(s.agent_name) AS name,max(s.developer) AS developer,
      count(*)::int AS profiles,count(*) FILTER (WHERE s.revoked_at IS NULL AND s.expires_at>stamp)::int AS active_profiles,
      sum(s.calls)::int AS calls,sum(s.refusals)::int AS refusals,NULL::timestamptz AS revoked_at
      FROM source s WHERE s.agent_key IS NOT NULL GROUP BY s.agent_key
    UNION ALL
    SELECT NULL,s.id,s.name,NULL,1,(s.revoked_at IS NULL AND s.expires_at>stamp)::int,s.calls,s.refusals,s.revoked_at
      FROM source s WHERE s.agent_key IS NULL
  )
  SELECT c.agent_key,c.profile_id,c.name,c.developer,c.profiles,c.active_profiles,c.calls,c.refusals,
    coalesce(s.stopped_at,c.revoked_at) AS stopped_at
  FROM combined c LEFT JOIN public.ops_agent_stop s ON s.agent_key=c.agent_key OR s.profile_id=c.profile_id
  ORDER BY stopped_at NULLS FIRST,c.name,c.agent_key,c.profile_id LIMIT 100
$$;

CREATE FUNCTION ops_set_merchant_pause(target uuid,should_pause boolean,reason text,trace text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  actor uuid := nullif(current_setting('app.actor',true),'')::uuid;
  stamp timestamptz := nullif(current_setting('app.now',true),'')::timestamptz;
BEGIN
  IF NOT public.session_is_operator() THEN RETURN 'NOT_FOUND'; END IF;
  IF NOT coalesce(length(btrim(reason)),0) BETWEEN 1 AND 2000 THEN RETURN 'NOTE_REQUIRED'; END IF;
  UPDATE public.merchant_profile m SET state=CASE WHEN should_pause THEN 'paused' ELSE 'active' END,
    operator_paused_at=CASE WHEN should_pause THEN stamp END,review_note=btrim(reason)
  WHERE m.organization_id=target AND (
    should_pause AND m.state='active' OR NOT should_pause AND m.state='paused' AND m.operator_paused_at IS NOT NULL
  );
  IF NOT FOUND THEN RETURN 'MERCHANT_STATE'; END IF;
  INSERT INTO public.audit_event(organization_id,actor_id,action,request_id,note)
    VALUES(target,actor,CASE WHEN should_pause THEN 'ops.merchant.pause' ELSE 'ops.merchant.restore' END,trace,btrim(reason));
  RETURN 'OK';
END
$$;

CREATE FUNCTION ops_disputes() RETURNS TABLE(id uuid,order_id uuid,message text,created_at timestamptz,
  resolved_at timestamptz,resolution_note text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT h.id,h.order_id,h.message,h.created_at,h.resolved_at,h.resolution_note FROM public.order_help h
  WHERE public.session_is_operator() ORDER BY (h.resolved_at IS NULL) DESC,h.created_at DESC,h.id LIMIT 100
$$;

CREATE FUNCTION ops_resolve_dispute(target uuid,reason text,trace text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  actor uuid := nullif(current_setting('app.actor',true),'')::uuid;
  stamp timestamptz := nullif(current_setting('app.now',true),'')::timestamptz;
  scope uuid;
BEGIN
  IF NOT public.session_is_operator() THEN RETURN 'NOT_FOUND'; END IF;
  IF NOT coalesce(length(btrim(reason)),0) BETWEEN 1 AND 2000 THEN RETURN 'NOTE_REQUIRED'; END IF;
  UPDATE public.order_help h SET resolved_at=stamp,resolution_note=btrim(reason)
    WHERE h.id=target AND h.resolved_at IS NULL RETURNING h.organization_id INTO scope;
  IF NOT FOUND THEN RETURN 'DISPUTE_STATE'; END IF;
  INSERT INTO public.audit_event(organization_id,actor_id,action,request_id,note)
    VALUES(scope,actor,'ops.dispute.resolve',trace,btrim(reason));
  RETURN 'OK';
END
$$;

CREATE FUNCTION ops_history() RETURNS TABLE(id bigint,action text,note text,occurred_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT a.id,a.action,a.note,a.occurred_at FROM public.audit_event a
    WHERE public.session_is_operator() AND (a.action LIKE ANY(ARRAY['ops.%','merchant.review.%','catalogue.correction.%'])
      OR a.action IN ('catalogue.join','catalogue.separate'))
    ORDER BY a.occurred_at DESC,a.id DESC LIMIT 100
$$;

REVOKE ALL ON FUNCTION cancel_pending_agent_requests(uuid,timestamptz,text,uuid[]), revoke_agent_access(uuid,timestamptz),
  registered_agent_stopped(text),ops_stop_agent(text,uuid,text,text),ops_agent_overview(timestamptz),
  ops_set_merchant_pause(uuid,boolean,text,text),ops_disputes(),ops_resolve_dispute(uuid,text,text),ops_history() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cancel_pending_agent_requests(uuid,timestamptz,text,uuid[]), revoke_agent_access(uuid,timestamptz),
  registered_agent_stopped(text),ops_stop_agent(text,uuid,text,text),ops_agent_overview(timestamptz),
  ops_set_merchant_pause(uuid,boolean,text,text),ops_disputes(),ops_resolve_dispute(uuid,text,text),ops_history() TO shop_app;
