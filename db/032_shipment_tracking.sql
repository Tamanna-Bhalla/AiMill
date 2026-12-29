
CREATE TABLE shipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  order_id uuid NOT NULL UNIQUE,
  carrier text NOT NULL,
  tracking_number text NOT NULL CHECK (length(btrim(tracking_number)) BETWEEN 1 AND 80),
  sent_at timestamptz NOT NULL,
  latest_event_at timestamptz NOT NULL,
  state text NOT NULL CHECK (state IN ('sent','on_the_way','out_for_delivery','delivered','exception')),
  quiet_at timestamptz,
  UNIQUE (organization_id,id),
  FOREIGN KEY (organization_id,order_id) REFERENCES customer_order (organization_id,id)
);

CREATE TABLE shipment_event (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  shipment_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('sent','on_the_way','out_for_delivery','delivered','exception')),
  event_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL,
  FOREIGN KEY (organization_id,shipment_id) REFERENCES shipment(organization_id,id)
);
CREATE INDEX shipment_event_order_time ON shipment_event(shipment_id,event_at DESC,id DESC);
CREATE INDEX shipment_quiet_due ON shipment(latest_event_at) WHERE quiet_at IS NULL AND state<>'delivered';

ALTER TABLE shipment ENABLE ROW LEVEL SECURITY;
ALTER TABLE shipment_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible_shipment ON shipment FOR SELECT USING (
  EXISTS (SELECT 1 FROM customer_order o WHERE (o.organization_id,o.id)=(shipment.organization_id,shipment.order_id))
);
CREATE POLICY visible_shipment_event ON shipment_event FOR SELECT USING (
  EXISTS (SELECT 1 FROM shipment s WHERE (s.organization_id,s.id)=(shipment_event.organization_id,shipment_event.shipment_id))
);
GRANT SELECT ON shipment,shipment_event TO shop_app;

CREATE FUNCTION merchant_pack_order(target uuid, actor uuid, request_key text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  current_status text;
  scope uuid := nullif(current_setting('app.org',true),'')::uuid;
BEGIN
  SELECT status INTO current_status FROM public.customer_order WHERE id=target AND seller_organization_id=scope FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF current_status='packed' THEN RETURN 'OK'; END IF;
  IF current_status<>'accepted' THEN RETURN 'ORDER_STATE'; END IF;
  UPDATE public.customer_order SET status='packed' WHERE id=target;
  INSERT INTO public.audit_event(organization_id,actor_id,action,request_id) VALUES(scope,actor,'order.pack',request_key);
  RETURN 'OK';
END
$$;

CREATE FUNCTION merchant_ship_order(target uuid, tracking text, actor uuid, request_key text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  current_order public.customer_order;
  parcel uuid;
  scope uuid := nullif(current_setting('app.org',true),'')::uuid;
  stamp timestamptz := nullif(current_setting('app.now',true),'')::timestamptz;
BEGIN
  SELECT * INTO current_order FROM public.customer_order WHERE id=target AND seller_organization_id=scope FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF current_order.status IN ('shipped','delivered') AND EXISTS (
    SELECT 1 FROM public.shipment WHERE order_id=target AND tracking_number=tracking) THEN RETURN 'OK'; END IF;
  IF current_order.status<>'packed' THEN RETURN 'ORDER_STATE'; END IF;
  INSERT INTO public.shipment(organization_id,order_id,carrier,tracking_number,sent_at,latest_event_at,state)
    VALUES(current_order.organization_id,target,'ShopSherpa simulator',tracking,stamp,stamp,'sent') RETURNING id INTO parcel;
  INSERT INTO public.shipment_event(id,organization_id,shipment_id,state,event_at,received_at)
    VALUES(gen_random_uuid(),current_order.organization_id,parcel,'sent',stamp,stamp);
  UPDATE public.customer_order SET status='shipped' WHERE id=target;
  INSERT INTO public.audit_event(organization_id,actor_id,action,request_id) VALUES(scope,actor,'order.ship',request_key);
  RETURN 'OK';
END
$$;

CREATE FUNCTION merchant_shipment_event(target uuid, event_id uuid, new_state text, happened timestamptz,
  actor uuid, request_key text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  current_order public.customer_order;
  parcel public.shipment;
  latest public.shipment_event;
  scope uuid := nullif(current_setting('app.org',true),'')::uuid;
  stamp timestamptz := nullif(current_setting('app.now',true),'')::timestamptz;
BEGIN
  SELECT * INTO current_order FROM public.customer_order WHERE id=target AND seller_organization_id=scope FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  SELECT * INTO parcel FROM public.shipment WHERE order_id=target;
  IF NOT FOUND THEN RETURN 'ORDER_STATE'; END IF;
  IF happened<parcel.sent_at OR happened>stamp OR stamp IS NULL THEN RETURN 'BAD_EVENT_TIME'; END IF;
  INSERT INTO public.shipment_event(id,organization_id,shipment_id,state,event_at,received_at)
    VALUES(event_id,parcel.organization_id,parcel.id,new_state,happened,stamp) ON CONFLICT(id) DO NOTHING;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.shipment_event e WHERE e.id=event_id AND e.shipment_id=parcel.id
      AND e.state=new_state AND e.event_at=happened) THEN RETURN 'OK'; END IF;
    RETURN 'EVENT_CONFLICT';
  END IF;
  SELECT * INTO latest FROM public.shipment_event WHERE shipment_id=parcel.id
    ORDER BY event_at DESC,CASE state WHEN 'delivered' THEN 4 WHEN 'out_for_delivery' THEN 3
      WHEN 'on_the_way' THEN 2 WHEN 'exception' THEN 1 ELSE 0 END DESC,id LIMIT 1;
  UPDATE public.shipment SET state=latest.state,latest_event_at=latest.event_at,
    quiet_at=CASE WHEN latest.event_at>parcel.latest_event_at OR latest.state='delivered' THEN NULL ELSE quiet_at END
    WHERE id=parcel.id;
  UPDATE public.customer_order SET status=CASE WHEN latest.state='delivered' THEN 'delivered' ELSE 'shipped' END,
    buyer_notice=CASE WHEN latest.event_at>parcel.latest_event_at OR latest.state='delivered' THEN NULL ELSE buyer_notice END
    WHERE id=target;
  INSERT INTO public.audit_event(organization_id,actor_id,action,request_id) VALUES(scope,actor,'shipment.event',request_key);
  RETURN 'OK';
END
$$;

CREATE FUNCTION mark_quiet_shipments(stamp timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  target record;
  affected integer := 0;
BEGIN
  FOR target IN SELECT o.id,s.id AS shipment_id FROM public.shipment s JOIN public.customer_order o ON o.id=s.order_id
    WHERE o.status='shipped' AND s.state<>'delivered' AND s.quiet_at IS NULL AND s.latest_event_at<=stamp-interval '72 hours'
    ORDER BY s.latest_event_at,s.id LIMIT 100 FOR UPDATE OF o SKIP LOCKED
  LOOP
    UPDATE public.shipment SET quiet_at=stamp WHERE id=target.shipment_id;
    UPDATE public.customer_order SET buyer_notice='There has been no tracking update for three days. The merchant has been asked to check.'
      WHERE id=target.id;
    affected := affected+1;
  END LOOP;
  RETURN affected;
END
$$;

REVOKE ALL ON FUNCTION merchant_pack_order(uuid,uuid,text),merchant_ship_order(uuid,text,uuid,text),
  merchant_shipment_event(uuid,uuid,text,timestamptz,uuid,text),mark_quiet_shipments(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION merchant_pack_order(uuid,uuid,text),merchant_ship_order(uuid,text,uuid,text),
  merchant_shipment_event(uuid,uuid,text,timestamptz,uuid,text),mark_quiet_shipments(timestamptz) TO shop_app;
