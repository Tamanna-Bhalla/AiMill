DROP FUNCTION ops_history();

CREATE FUNCTION ops_history() RETURNS TABLE(id bigint,action text,note text,occurred_at timestamptz,actor_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT a.id,a.action,a.note,a.occurred_at,
    coalesce(u.full_name,CASE WHEN a.actor_id='00000000-0000-0000-0000-000000000000' THEN 'System' ELSE 'Former user' END)
  FROM public.audit_event a LEFT JOIN public.app_user u ON u.id=a.actor_id
  WHERE public.session_is_operator() AND (a.action LIKE ANY(ARRAY['ops.%','merchant.review.%','catalogue.correction.%'])
    OR a.action IN ('catalogue.join','catalogue.separate','payment.amount_mismatch'))
  ORDER BY a.occurred_at DESC,a.id DESC LIMIT 100
$$;
REVOKE ALL ON FUNCTION ops_history() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_history() TO shop_app;
