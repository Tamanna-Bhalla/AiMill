
CREATE TABLE catalogue_image (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  product_id uuid NOT NULL REFERENCES catalogue_product,
  content_type text NOT NULL CHECK (content_type IN ('image/png','image/jpeg')),
  width integer NOT NULL CHECK (width BETWEEN 800 AND 8192),
  height integer NOT NULL CHECK (height BETWEEN 800 AND 8192),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 2097152),
  state text NOT NULL DEFAULT 'visible' CHECK (state IN ('visible','held','removed')),
  created_at timestamptz NOT NULL
);
CREATE INDEX catalogue_image_product ON catalogue_image(product_id);
CREATE TABLE catalogue_image_report (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  image_id uuid NOT NULL REFERENCES catalogue_image,
  actor_id uuid NOT NULL REFERENCES app_user,
  reason text NOT NULL,
  decision text CHECK (decision IN ('restore','remove')),
  review_note text,
  created_at timestamptz NOT NULL
);
ALTER TABLE catalogue_image ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalogue_image_report ENABLE ROW LEVEL SECURITY;
CREATE POLICY catalogue_image_scope ON catalogue_image FOR SELECT USING (
  organization_id=nullif(current_setting('app.org',true),'')::uuid OR public.session_is_operator()
);
CREATE POLICY catalogue_image_report_scope ON catalogue_image_report FOR SELECT USING (
  organization_id=nullif(current_setting('app.org',true),'')::uuid OR public.session_is_operator()
);
GRANT SELECT (id,organization_id,product_id,content_type,width,height,state,created_at) ON catalogue_image TO shop_app;
GRANT SELECT ON catalogue_image_report TO shop_app;

CREATE FUNCTION upload_catalogue_image(target uuid,mime text,w integer,h integer,bytes bytea)
RETURNS TABLE(code text,image_id uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  scope uuid := nullif(current_setting('app.org',true),'')::uuid;
  product uuid;
BEGIN
  SELECT catalogue_product_id INTO product FROM public.offer WHERE id=target AND organization_id=scope AND NOT catalogue_held;
  IF product IS NULL THEN RETURN QUERY SELECT 'NOT_FOUND',NULL::uuid; RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(product::text,8));
  IF (SELECT count(*) FROM public.catalogue_image i WHERE i.product_id=product AND i.state<>'removed')>=8 THEN
    RETURN QUERY SELECT 'IMAGE_LIMIT',NULL::uuid; RETURN;
  END IF;
  INSERT INTO public.catalogue_image(organization_id,product_id,content_type,width,height,content,created_at)
    VALUES(scope,product,mime,w,h,bytes,nullif(current_setting('app.now',true),'')::timestamptz) RETURNING id INTO image_id;
  code:='OK';
  RETURN NEXT;
END
$$;

CREATE FUNCTION visible_catalogue_images(product uuid) RETURNS TABLE(id uuid,width integer,height integer)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT i.id,i.width,i.height FROM public.catalogue_image i WHERE i.product_id=product AND i.state='visible'
    AND EXISTS (SELECT 1 FROM public.offer o JOIN public.organization org ON org.id=o.organization_id
      LEFT JOIN public.merchant_profile m ON m.organization_id=org.id WHERE o.catalogue_product_id=product
      AND NOT o.catalogue_held AND org.status='active' AND (m.organization_id IS NULL OR m.state='active'))
  ORDER BY i.created_at,i.id
$$;

CREATE FUNCTION read_catalogue_image(target uuid,product uuid)
RETURNS TABLE(content_type text,content bytea)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT i.content_type,i.content FROM public.catalogue_image i JOIN public.visible_catalogue_images(product) p ON p.id=i.id
    WHERE i.id=target
$$;

CREATE FUNCTION report_catalogue_image(target uuid,product uuid,actor uuid,reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  UPDATE public.catalogue_image SET state='held' WHERE id=target AND state='visible'
    AND EXISTS(SELECT 1 FROM public.visible_catalogue_images(product) WHERE id=target);
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.catalogue_image_report(organization_id,image_id,actor_id,reason,created_at)
    VALUES(nullif(current_setting('app.org',true),'')::uuid,target,actor,reason,
      nullif(current_setting('app.now',true),'')::timestamptz);
  RETURN true;
END
$$;

CREATE FUNCTION resolve_catalogue_image(target uuid,choice text,note text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE image uuid;
BEGIN
  IF NOT public.session_is_operator() THEN RETURN 'NOT_FOUND'; END IF;
  IF choice NOT IN ('restore','remove') THEN RETURN 'CATALOGUE_STATE'; END IF;
  UPDATE public.catalogue_image_report SET decision=choice,review_note=note WHERE id=target AND decision IS NULL RETURNING image_id INTO image;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  UPDATE public.catalogue_image SET state=CASE WHEN choice='restore' THEN 'visible' ELSE 'removed' END WHERE id=image;
  RETURN 'OK';
END
$$;

REVOKE ALL ON FUNCTION upload_catalogue_image(uuid,text,integer,integer,bytea),visible_catalogue_images(uuid),
  read_catalogue_image(uuid,uuid),report_catalogue_image(uuid,uuid,uuid,text),resolve_catalogue_image(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION upload_catalogue_image(uuid,text,integer,integer,bytea),visible_catalogue_images(uuid),
  read_catalogue_image(uuid,uuid),report_catalogue_image(uuid,uuid,uuid,text),resolve_catalogue_image(uuid,text,text) TO shop_app;
