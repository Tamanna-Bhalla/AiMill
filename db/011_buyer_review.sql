CREATE TABLE buyer_address (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  buyer_id uuid NOT NULL,
  label text NOT NULL,
  line1 text NOT NULL,
  pin integer NOT NULL CHECK (pin BETWEEN 100000 AND 999999),
  UNIQUE (organization_id,buyer_id,id),
  FOREIGN KEY (organization_id,buyer_id) REFERENCES app_user (organization_id,id)
);
ALTER TABLE buyer_address ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_buyer_addresses ON buyer_address
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
GRANT SELECT,INSERT ON buyer_address TO shop_app;

ALTER TABLE quote
  ADD COLUMN address_id uuid,
  ADD COLUMN replaces_quote_id uuid,
  ADD COLUMN declined_at timestamptz,
  ADD COLUMN payment_state text CHECK (payment_state IN ('ready','pending','failed','paid')),
  ADD FOREIGN KEY (organization_id,buyer_id,address_id) REFERENCES buyer_address (organization_id,buyer_id,id),
  ADD FOREIGN KEY (organization_id,replaces_quote_id) REFERENCES quote (organization_id,id),
  ADD CHECK (declined_at IS NULL OR declined_at IS NOT DISTINCT FROM superseded_at);
UPDATE quote q SET replaces_quote_id=old.id FROM quote old
  WHERE q.buyer_id=old.buyer_id AND starts_with(q.creation_key,'refresh:' || old.id::text || ':');
CREATE UNIQUE INDEX quote_replacement ON quote (replaces_quote_id) WHERE replaces_quote_id IS NOT NULL;
UPDATE quote q SET payment_state=CASE WHEN EXISTS (SELECT 1 FROM customer_order o WHERE o.quote_id=q.id)
  THEN 'paid' ELSE 'ready' END WHERE payment_id IS NOT NULL;
GRANT UPDATE (address_id,declined_at,payment_state) ON quote TO shop_app;

ALTER TABLE payment_event ADD COLUMN status text NOT NULL DEFAULT 'paid' CHECK (status IN ('pending','failed','paid'));

CREATE OR REPLACE FUNCTION complete_order(target_quote uuid, event_id uuid, as_of timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  q public.quote%ROWTYPE;
  seller uuid;
  order_id uuid;
BEGIN
  SELECT * INTO q FROM public.quote
    WHERE id=target_quote AND organization_id=nullif(current_setting('app.org',true),'')::uuid FOR UPDATE;
  IF NOT FOUND OR q.approved_at IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.payment_event e WHERE e.id=event_id AND e.quote_id=q.id
      AND e.organization_id=q.organization_id AND e.amount_paise=q.total_paise AND e.status='paid'
  ) THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='PAYMENT_NOT_APPROVED';
  END IF;
  SELECT id INTO order_id FROM public.customer_order WHERE quote_id=q.id;
  IF FOUND THEN RETURN order_id; END IF;
  IF q.expires_at<=as_of OR q.expired_at IS NOT NULL OR q.superseded_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='QUOTE_EXPIRED';
  END IF;
  UPDATE public.offer o SET stock=o.stock-q.quantity, stock_changed_at=greatest(o.stock_changed_at,as_of)
    WHERE o.id=q.offer_id AND o.stock>=q.quantity AND q.pin BETWEEN o.pin_min AND o.pin_max
      AND o.price_paise=q.unit_price_paise AND o.delivery_paise=q.delivery_paise
      AND EXISTS (SELECT 1 FROM public.organization org WHERE org.id=o.organization_id AND org.status='active')
    RETURNING o.organization_id INTO seller;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='OFFER_CHANGED';
  END IF;
  INSERT INTO public.customer_order (organization_id,seller_organization_id,quote_id,buyer_id,agent_id,title,
    merchant,quantity,total_paise,arrival_date,created_at)
    VALUES (q.organization_id,seller,q.id,q.buyer_id,q.agent_id,q.title,q.merchant,q.quantity,q.total_paise,q.arrival_date,as_of)
    RETURNING id INTO order_id;
  RETURN order_id;
END;
$$;
