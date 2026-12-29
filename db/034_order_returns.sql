
CREATE TABLE return_photo (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  order_id uuid NOT NULL,
  name text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('image/png','image/jpeg')),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 2097152),
  created_at timestamptz NOT NULL,
  UNIQUE (organization_id,order_id,id),
  FOREIGN KEY (organization_id,order_id) REFERENCES customer_order(organization_id,id)
);

CREATE TABLE return_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  order_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity>0),
  reason text NOT NULL CHECK (reason IN ('damaged','wrong_item','missing_parts','changed_mind','defective')),
  solution text NOT NULL CHECK (solution IN ('replace','refund','repair')),
  unopened boolean NOT NULL,
  photo_id uuid UNIQUE,
  status text NOT NULL CHECK (status IN ('review','approved','rejected','replacement_sent','closed')),
  merchant_note text,
  replacement_tracking text,
  request_key uuid NOT NULL,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  UNIQUE (organization_id,order_id,request_key),
  FOREIGN KEY (organization_id,order_id) REFERENCES customer_order(organization_id,id),
  FOREIGN KEY (organization_id,order_id,photo_id) REFERENCES return_photo(organization_id,order_id,id)
);
CREATE INDEX return_request_order ON return_request(order_id,created_at DESC);
ALTER TABLE return_photo ENABLE ROW LEVEL SECURITY;
ALTER TABLE return_request ENABLE ROW LEVEL SECURITY;
CREATE POLICY buyer_photo ON return_photo USING (
  organization_id=nullif(current_setting('app.org',true),'')::uuid
);
CREATE POLICY visible_return ON return_request FOR SELECT USING (
  EXISTS (SELECT 1 FROM customer_order o WHERE (o.organization_id,o.id)=(return_request.organization_id,return_request.order_id))
);
CREATE POLICY buyer_return_insert ON return_request FOR INSERT WITH CHECK (
  organization_id=nullif(current_setting('app.org',true),'')::uuid
);
GRANT SELECT (id,organization_id,order_id,name,content_type,created_at),INSERT ON return_photo TO shop_app;
GRANT SELECT,INSERT ON return_request TO shop_app;

CREATE FUNCTION change_return(target uuid, choice text, note text, tracking text, actor uuid, request_key text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  item public.return_request;
  next_state text;
  scope uuid := nullif(current_setting('app.org',true),'')::uuid;
  stamp timestamptz := nullif(current_setting('app.now',true),'')::timestamptz;
BEGIN
  SELECT r.* INTO item FROM public.return_request r JOIN public.customer_order o ON o.id=r.order_id
    WHERE r.id=target AND o.seller_organization_id=scope FOR UPDATE OF r;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  next_state := CASE
    WHEN choice='approve' AND item.status='review' THEN 'approved'
    WHEN choice='reject' AND item.status='review' AND length(btrim(note))>0 THEN 'rejected'
    WHEN choice='send_replacement' AND item.status='approved' AND item.solution='replace'
      AND length(btrim(tracking))>0 THEN 'replacement_sent'
    WHEN choice='close' AND (item.status='replacement_sent' OR (item.status='approved' AND item.solution='repair')) THEN 'closed'
  END;
  IF next_state IS NULL THEN RETURN 'RETURN_STATE'; END IF;
  UPDATE public.return_request SET status=next_state,merchant_note=coalesce(note,merchant_note),
    replacement_tracking=coalesce(tracking,replacement_tracking),updated_at=stamp WHERE id=target;
  INSERT INTO public.audit_event(organization_id,actor_id,action,request_id) VALUES(scope,actor,'return.' || choice,request_key);
  RETURN 'OK';
END
$$;

CREATE FUNCTION read_return_photo(target uuid) RETURNS TABLE(name text,content_type text,content bytea)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p.name,p.content_type,p.content FROM public.return_photo p
  WHERE p.id=target AND EXISTS(SELECT 1 FROM public.return_request r WHERE r.photo_id=p.id)
$$;
REVOKE ALL ON FUNCTION change_return(uuid,text,text,text,uuid,text),read_return_photo(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION change_return(uuid,text,text,text,uuid,text),read_return_photo(uuid) TO shop_app;
