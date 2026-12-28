ALTER TABLE quote ADD COLUMN expired_at timestamptz;
CREATE INDEX quote_expiry_queue ON quote (expires_at, id) WHERE expired_at IS NULL AND superseded_at IS NULL;

CREATE FUNCTION expire_quotes(as_of timestamptz) RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  WITH due AS (
    SELECT q.id FROM public.quote q
    WHERE q.expires_at<=as_of AND q.expired_at IS NULL AND q.superseded_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.customer_order o WHERE o.quote_id=q.id)
    ORDER BY q.expires_at,q.id LIMIT 100 FOR UPDATE OF q SKIP LOCKED
  ), expired AS (
    UPDATE public.quote q SET expired_at=as_of FROM due WHERE q.id=due.id
    RETURNING q.id,q.organization_id
  ), released AS (
    UPDATE public.agent_spend s SET state='released',closed_at=as_of FROM expired e
    WHERE s.organization_id=e.organization_id AND s.quote_id=e.id AND s.state='open'
  )
  SELECT count(*)::integer FROM expired
$$;
REVOKE ALL ON FUNCTION expire_quotes(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION expire_quotes(timestamptz) TO shop_app;

CREATE OR REPLACE FUNCTION held_quantity(target_offer uuid, as_of timestamptz) RETURNS bigint
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT coalesce(sum(q.quantity),0) FROM public.quote q
  WHERE q.offer_id=target_offer AND q.expires_at>as_of AND q.expired_at IS NULL AND q.superseded_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.customer_order o WHERE o.quote_id=q.id)
$$;
