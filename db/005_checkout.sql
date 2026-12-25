CREATE TABLE quote (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  buyer_id uuid NOT NULL,
  agent_id uuid,
  offer_id uuid NOT NULL REFERENCES offer,
  creation_key text NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100),
  pin integer NOT NULL CHECK (pin BETWEEN 100000 AND 999999),
  title text NOT NULL,
  merchant text NOT NULL,
  return_policy text NOT NULL,
  arrival_date date NOT NULL,
  unit_price_paise integer NOT NULL CHECK (unit_price_paise > 0),
  delivery_paise integer NOT NULL CHECK (delivery_paise >= 0),
  total_paise integer GENERATED ALWAYS AS (unit_price_paise * quantity + delivery_paise) STORED,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  requested_at timestamptz,
  superseded_at timestamptz,
  approved_at timestamptz,
  payment_id uuid UNIQUE,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, buyer_id, creation_key),
  FOREIGN KEY (organization_id, buyer_id) REFERENCES app_user (organization_id, id),
  FOREIGN KEY (organization_id, buyer_id, agent_id) REFERENCES agent_profile (organization_id, buyer_id, id)
);
CREATE INDEX active_offer_quotes ON quote (offer_id, expires_at) WHERE superseded_at IS NULL;
CREATE INDEX agent_quotes ON quote (agent_id, expires_at) WHERE superseded_at IS NULL;
CREATE TABLE customer_order (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  seller_organization_id uuid NOT NULL REFERENCES organization,
  quote_id uuid NOT NULL UNIQUE,
  buyer_id uuid NOT NULL,
  agent_id uuid,
  title text NOT NULL,
  merchant text NOT NULL,
  quantity integer NOT NULL,
  total_paise integer NOT NULL,
  arrival_date date NOT NULL,
  created_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'placed' CHECK (status IN ('placed','packed','shipped','delivered')),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, quote_id) REFERENCES quote (organization_id, id),
  FOREIGN KEY (organization_id, buyer_id) REFERENCES app_user (organization_id, id)
);
CREATE TABLE payment_event (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organization,
  quote_id uuid NOT NULL,
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  received_at timestamptz NOT NULL,
  FOREIGN KEY (organization_id, quote_id) REFERENCES quote (organization_id, id)
);

ALTER TABLE quote ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_order ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_quote ON quote
  USING (organization_id = nullif(current_setting('app.org', true), '')::uuid);
CREATE POLICY visible_order ON customer_order FOR SELECT
  USING (nullif(current_setting('app.org', true), '')::uuid IN (organization_id, seller_organization_id));
CREATE POLICY tenant_payment_event ON payment_event
  USING (organization_id = nullif(current_setting('app.org', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE (requested_at,superseded_at,approved_at,payment_id) ON quote TO shop_app;
GRANT SELECT ON customer_order TO shop_app;
GRANT SELECT, INSERT ON payment_event TO shop_app;
GRANT SELECT (id,organization_id,buyer_id,name,scopes,categories,order_limit_paise,month_limit_paise,expires_at,revoked_at),
  UPDATE (revoked_at) ON agent_profile TO shop_app;

CREATE FUNCTION agent_identity(h text, as_of timestamptz)
RETURNS TABLE (id uuid, organization_id uuid, buyer_id uuid)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT a.id, a.organization_id, a.buyer_id FROM public.agent_profile a
  JOIN public.organization o ON o.id=a.organization_id
  JOIN public.app_user u ON (u.organization_id,u.id)=(a.organization_id,a.buyer_id)
  WHERE a.token_hash=h AND a.revoked_at IS NULL AND a.expires_at>as_of AND o.status='active'
    AND 'consumer'=ANY(u.roles)
$$;

CREATE FUNCTION held_quantity(target_offer uuid, as_of timestamptz) RETURNS bigint
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT coalesce(sum(q.quantity),0) FROM public.quote q
  WHERE q.offer_id=target_offer AND q.expires_at>as_of AND q.superseded_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.customer_order o WHERE o.quote_id=q.id)
$$;

CREATE FUNCTION payment_owner(target_payment uuid) RETURNS TABLE (organization_id uuid, quote_id uuid)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT q.organization_id, q.id FROM public.quote q
  JOIN public.organization o ON o.id=q.organization_id
  WHERE q.payment_id=target_payment AND o.status='active'
$$;

-- Only a recorded event for an approved quote can consume stock. Lock quote then offer.
CREATE FUNCTION complete_order(target_quote uuid, event_id uuid, as_of timestamptz) RETURNS uuid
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
      AND e.organization_id=q.organization_id AND e.amount_paise=q.total_paise
  ) THEN
    RAISE EXCEPTION USING ERRCODE='P0001', MESSAGE='PAYMENT_NOT_APPROVED';
  END IF;
  SELECT id INTO order_id FROM public.customer_order WHERE quote_id=q.id;
  IF FOUND THEN RETURN order_id; END IF;
  IF q.expires_at<=as_of OR q.superseded_at IS NOT NULL THEN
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

REVOKE ALL ON FUNCTION agent_identity(text,timestamptz), held_quantity(uuid,timestamptz),
  payment_owner(uuid), complete_order(uuid,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION agent_identity(text,timestamptz), held_quantity(uuid,timestamptz),
  payment_owner(uuid), complete_order(uuid,uuid,timestamptz) TO shop_app;
