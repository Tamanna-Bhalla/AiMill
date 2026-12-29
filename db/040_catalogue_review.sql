
CREATE TABLE catalogue_product (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  title text NOT NULL,
  category text NOT NULL,
  brand text,
  model text,
  gtin text,
  variant text NOT NULL,
  power_w integer,
  country_of_origin text,
  created_at timestamptz NOT NULL
);
CREATE INDEX catalogue_barcode ON catalogue_product(gtin) WHERE gtin IS NOT NULL;
CREATE INDEX catalogue_model ON catalogue_product(category,model) WHERE model IS NOT NULL;
ALTER TABLE offer ADD COLUMN catalogue_product_id uuid REFERENCES catalogue_product;
ALTER TABLE offer ADD COLUMN catalogue_held boolean NOT NULL DEFAULT false;
ALTER TABLE variant ADD COLUMN power_confirmed boolean NOT NULL DEFAULT true;

CREATE TABLE catalogue_match (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  offer_id uuid NOT NULL,
  candidate_id uuid REFERENCES catalogue_product,
  decision text NOT NULL CHECK (decision IN ('new','joined','review','separated','superseded')),
  points integer NOT NULL CHECK (points BETWEEN 0 AND 100),
  revision bigint GENERATED ALWAYS AS IDENTITY,
  facts jsonb NOT NULL,
  note text,
  actor_id uuid,
  decided_at timestamptz NOT NULL,
  FOREIGN KEY (organization_id,offer_id) REFERENCES offer(organization_id,id)
);
CREATE INDEX catalogue_match_offer ON catalogue_match(offer_id,revision DESC);
CREATE UNIQUE INDEX catalogue_open_review ON catalogue_match(offer_id) WHERE decision='review';

CREATE TABLE catalogue_correction (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  offer_id uuid NOT NULL,
  product_id uuid NOT NULL REFERENCES catalogue_product,
  proposed_title text NOT NULL,
  explanation text NOT NULL,
  state text NOT NULL DEFAULT 'review' CHECK (state IN ('review','approved','rejected')),
  review_note text,
  created_at timestamptz NOT NULL,
  FOREIGN KEY (organization_id,offer_id) REFERENCES offer(organization_id,id)
);

DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['catalogue_product','catalogue_match','catalogue_correction']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY catalogue_tenant ON public.%I USING
      (organization_id=nullif(current_setting(''app.org'',true),'''')::uuid)',relation);
    EXECUTE format('CREATE POLICY catalogue_ops ON public.%I FOR SELECT USING (public.session_is_operator())',relation);
  END LOOP;
END
$$;
GRANT SELECT,INSERT ON catalogue_product,catalogue_match,catalogue_correction TO shop_app;
GRANT UPDATE (decision) ON catalogue_match TO shop_app;
CREATE POLICY operator_catalogue_offer ON offer FOR SELECT USING (public.session_is_operator());

CREATE FUNCTION catalogue_candidates(barcode text,kind text,model_key text)
RETURNS TABLE(id uuid,title text,category text,brand text,model text,gtin text,variant text,power_w integer)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p.id,p.title,p.category,p.brand,p.model,p.gtin,p.variant,p.power_w FROM public.catalogue_product p
  WHERE (barcode IS NOT NULL AND p.gtin=barcode) OR (model_key IS NOT NULL AND p.category=kind AND p.model=model_key)
  ORDER BY (barcode IS NOT NULL AND p.gtin=barcode) DESC,p.id LIMIT 100
$$;

CREATE FUNCTION resolve_catalogue_match(target uuid,choice text,reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  item public.catalogue_match;
  product_id uuid;
  facts jsonb;
  actor uuid := nullif(current_setting('app.actor',true),'')::uuid;
  stamp timestamptz := nullif(current_setting('app.now',true),'')::timestamptz;
BEGIN
  IF NOT public.session_is_operator() THEN RETURN 'NOT_FOUND'; END IF;
  PERFORM pg_advisory_xact_lock(873104);
  SELECT * INTO item FROM public.catalogue_match WHERE id=target FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF (choice='join' AND (item.decision<>'review' OR item.candidate_id IS NULL)) OR
     (choice='separate' AND item.decision NOT IN ('review','joined')) OR choice NOT IN ('join','separate')
     THEN RETURN 'CATALOGUE_STATE'; END IF;
  IF item.id IS DISTINCT FROM (SELECT id FROM public.catalogue_match WHERE offer_id=item.offer_id
    AND decision<>'superseded' ORDER BY revision DESC LIMIT 1) THEN RETURN 'CATALOGUE_STATE'; END IF;
  facts:=item.facts;
  product_id:=item.candidate_id;
  IF choice='separate' THEN
    INSERT INTO public.catalogue_product(organization_id,title,category,brand,model,variant,power_w,country_of_origin,created_at)
      VALUES(item.organization_id,facts->>'title',facts->>'category',facts->>'brand',facts->>'model',
        facts->>'variant',(facts->>'power_w')::integer,facts->>'country_of_origin',stamp) RETURNING id INTO product_id;
  END IF;
  UPDATE public.catalogue_match SET decision='superseded' WHERE id=target;
  UPDATE public.offer SET catalogue_product_id=product_id,catalogue_held=false WHERE id=item.offer_id;
  INSERT INTO public.catalogue_match(organization_id,offer_id,candidate_id,decision,points,facts,note,actor_id,decided_at)
    VALUES(item.organization_id,item.offer_id,product_id,CASE WHEN choice='join' THEN 'joined' ELSE 'separated' END,
           item.points,facts,reason,actor,stamp);
  INSERT INTO public.audit_event(organization_id,actor_id,action,request_id) VALUES(item.organization_id,actor,'catalogue.'||choice,target::text);
  RETURN 'OK';
END
$$;

CREATE FUNCTION resolve_catalogue_correction(target uuid,choice text,reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  item public.catalogue_correction;
  actor uuid := nullif(current_setting('app.actor',true),'')::uuid;
BEGIN
  IF NOT public.session_is_operator() THEN RETURN 'NOT_FOUND'; END IF;
  SELECT * INTO item FROM public.catalogue_correction WHERE id=target FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF item.state<>'review' OR choice NOT IN ('approve','reject') THEN RETURN 'CATALOGUE_STATE'; END IF;
  IF choice='approve' THEN
    UPDATE public.catalogue_product SET title=item.proposed_title WHERE id=item.product_id;
  END IF;
  UPDATE public.catalogue_correction SET state=CASE WHEN choice='approve' THEN 'approved' ELSE 'rejected' END,
    review_note=reason WHERE id=target;
  INSERT INTO public.audit_event(organization_id,actor_id,action,request_id) VALUES(item.organization_id,actor,'catalogue.correction.'||choice,target::text);
  RETURN 'OK';
END
$$;

REVOKE ALL ON FUNCTION catalogue_candidates(text,text,text),resolve_catalogue_match(uuid,text,text),
  resolve_catalogue_correction(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalogue_candidates(text,text,text),resolve_catalogue_match(uuid,text,text),
  resolve_catalogue_correction(uuid,text,text) TO shop_app;

CREATE OR REPLACE VIEW published_offer AS
  SELECT o.id,coalesce(cp.title,p.title) AS title,p.category,v.label,v.power_w,org.name AS merchant,o.price_paise,o.stock,
    o.pin_min,o.pin_max,o.delivery_paise,o.delivery_days,o.return_policy,o.updated_at,o.stock_as_of,
    org.reliability_score,o.free_delivery_from_paise,org.return_cost_paise,o.catalogue_product_id,v.power_confirmed
  FROM offer o JOIN variant v ON (v.organization_id,v.id)=(o.organization_id,o.variant_id)
  JOIN product p ON (p.organization_id,p.id)=(v.organization_id,v.product_id)
  JOIN organization org ON org.id=o.organization_id
  LEFT JOIN merchant_profile m ON m.organization_id=org.id
  LEFT JOIN catalogue_product cp ON cp.id=o.catalogue_product_id
  WHERE org.status='active' AND (m.organization_id IS NULL OR m.state='active') AND NOT o.catalogue_held;

-- Resolve catalogue relationships by their existing unique keys when fresh imports lack planner statistics.
CREATE OR REPLACE FUNCTION searchable_catalogue(categories text[],as_of timestamptz) RETURNS SETOF published_offer
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT o.id,coalesce(cp.title,p.title),p.category,v.label,v.power_w,org.name,o.price_paise,o.stock,
    o.pin_min,o.pin_max,o.delivery_paise,o.delivery_days,o.return_policy,o.updated_at,o.stock_as_of,
    org.reliability_score,o.free_delivery_from_paise,org.return_cost_paise,o.catalogue_product_id,v.power_confirmed
  FROM public.offer o
  JOIN LATERAL (
    SELECT v.product_id,v.label,v.power_w,v.power_confirmed FROM public.variant v
    WHERE (v.organization_id,v.id)=(o.organization_id,o.variant_id) LIMIT 1
  ) v ON true
  JOIN LATERAL (
    SELECT p.title,p.category FROM public.product p
    WHERE (p.organization_id,p.id)=(o.organization_id,v.product_id)
      AND (categories IS NULL OR p.category=ANY(categories)) LIMIT 1
  ) p ON true
  JOIN public.organization org ON org.id=o.organization_id
  LEFT JOIN public.merchant_profile m ON m.organization_id=org.id
  LEFT JOIN public.catalogue_product cp ON cp.id=o.catalogue_product_id
  WHERE NOT o.catalogue_held AND (m.organization_id IS NULL OR m.state='active') AND org.status='active' AND o.stock>0 AND o.stock_as_of BETWEEN as_of-interval '72 hours' AND as_of
$$;


