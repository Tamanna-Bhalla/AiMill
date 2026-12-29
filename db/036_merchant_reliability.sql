
CREATE TABLE merchant_score (
  organization_id uuid NOT NULL REFERENCES organization,
  score_date date NOT NULL,
  orders integer NOT NULL CHECK (orders>=0),
  cancelled integer NOT NULL CHECK (cancelled BETWEEN 0 AND orders),
  late integer NOT NULL CHECK (late BETWEEN 0 AND orders),
  score integer CHECK (score BETWEEN 0 AND 100),
  PRIMARY KEY (organization_id,score_date)
);
ALTER TABLE merchant_score ENABLE ROW LEVEL SECURITY;
CREATE POLICY merchant_score_scope ON merchant_score
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
GRANT SELECT ON merchant_score TO shop_app;
CREATE INDEX customer_order_merchant_created ON customer_order(seller_organization_id,created_at);

CREATE FUNCTION reliability_score_for(orders integer,cancelled integer,late integer) RETURNS integer
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN orders>=20 THEN greatest(0,round(100-(300.0*cancelled+200.0*late)/orders)::integer) END
$$;

CREATE FUNCTION record_merchant_scores(stamp timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  day_ist date := (stamp AT TIME ZONE 'Asia/Kolkata')::date;
  saved integer;
BEGIN
  PERFORM pg_advisory_xact_lock(742995924);
  WITH merchants AS (
    SELECT DISTINCT u.organization_id FROM public.app_user u
    WHERE u.roles && ARRAY['merchant_owner','catalogue_manager']::text[]
      AND NOT EXISTS (SELECT 1 FROM public.merchant_score m
        WHERE m.organization_id=u.organization_id AND m.score_date=day_ist)
  ), sample AS (
    SELECT m.organization_id,count(o.id)::int AS orders,
      count(o.id) FILTER (WHERE o.status='cancelled' AND o.cancel_reason IS DISTINCT FROM 'buyer_requested')::int AS cancelled,
      count(o.id) FILTER (WHERE s.state='delivered' AND (s.latest_event_at AT TIME ZONE 'Asia/Kolkata')::date>o.arrival_date)::int AS late
    FROM merchants m LEFT JOIN public.customer_order o
      ON o.seller_organization_id=m.organization_id AND o.created_at BETWEEN stamp-interval '90 days' AND stamp
      LEFT JOIN public.shipment s ON s.order_id=o.id
    GROUP BY m.organization_id
  )
  INSERT INTO public.merchant_score (organization_id,score_date,orders,cancelled,late,score)
    SELECT organization_id,day_ist,orders,cancelled,late,public.reliability_score_for(orders,cancelled,late) FROM sample
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS saved = ROW_COUNT;
  UPDATE public.organization o SET reliability_score=m.score FROM public.merchant_score m
    WHERE m.organization_id=o.id AND m.score_date=day_ist AND m.score IS NOT NULL AND o.reliability_score IS DISTINCT FROM m.score
      AND NOT EXISTS (SELECT 1 FROM public.merchant_score newer WHERE newer.organization_id=o.id AND newer.score_date>day_ist);
  RETURN saved;
END
$$;

REVOKE ALL ON FUNCTION record_merchant_scores(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_merchant_scores(timestamptz) TO shop_app;
