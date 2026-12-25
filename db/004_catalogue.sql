CREATE TABLE product (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  category text NOT NULL,
  title text NOT NULL,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, category, title)
);
CREATE TABLE variant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  product_id uuid NOT NULL,
  label text NOT NULL,
  power_w integer CHECK (power_w > 0),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, product_id, label),
  FOREIGN KEY (organization_id, product_id) REFERENCES product (organization_id, id)
);
CREATE TABLE offer (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  variant_id uuid NOT NULL,
  sku text NOT NULL,
  price_paise integer NOT NULL CHECK (price_paise BETWEEN 1 AND 10000000),
  stock integer NOT NULL CHECK (stock >= 0),
  pin_min integer NOT NULL CHECK (pin_min BETWEEN 100000 AND 999999),
  pin_max integer NOT NULL CHECK (pin_max BETWEEN pin_min AND 999999),
  delivery_paise integer NOT NULL CHECK (delivery_paise BETWEEN 0 AND 1000000),
  delivery_days integer NOT NULL CHECK (delivery_days BETWEEN 0 AND 30),
  return_policy text NOT NULL,
  updated_at timestamptz NOT NULL,
  stock_changed_at timestamptz NOT NULL DEFAULT '-infinity',
  missing_runs integer NOT NULL DEFAULT 0,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, sku),
  FOREIGN KEY (organization_id, variant_id) REFERENCES variant (organization_id, id)
);
CREATE TABLE feed_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  fingerprint text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('full', 'delta')),
  row_count integer NOT NULL,
  result jsonb NOT NULL,
  UNIQUE (organization_id, fingerprint)
);

ALTER TABLE product ENABLE ROW LEVEL SECURITY;
ALTER TABLE variant ENABLE ROW LEVEL SECURITY;
ALTER TABLE offer ENABLE ROW LEVEL SECURITY;
ALTER TABLE feed_run ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_product ON product
  USING (organization_id = nullif(current_setting('app.org', true), '')::uuid);
CREATE POLICY tenant_variant ON variant
  USING (organization_id = nullif(current_setting('app.org', true), '')::uuid);
CREATE POLICY tenant_offer ON offer
  USING (organization_id = nullif(current_setting('app.org', true), '')::uuid);
CREATE POLICY tenant_feed_run ON feed_run
  USING (organization_id = nullif(current_setting('app.org', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON product, variant, offer, feed_run TO shop_app;

-- This view stays private. Only the two restricted catalogue functions expose its rows.
CREATE VIEW published_offer AS
  SELECT o.id, p.title, p.category, v.label, v.power_w, org.name AS merchant, o.price_paise,
    o.stock, o.pin_min, o.pin_max, o.delivery_paise, o.delivery_days, o.return_policy, o.updated_at
  FROM offer o
  JOIN variant v ON (v.organization_id, v.id) = (o.organization_id, o.variant_id)
  JOIN product p ON (p.organization_id, p.id) = (v.organization_id, v.product_id)
  JOIN organization org ON org.id = o.organization_id
  WHERE org.status = 'active';

CREATE FUNCTION catalogue_offers(categories text[], keyword_pattern text, pin integer, max_cost integer,
  power integer, as_of timestamptz) RETURNS SETOF published_offer
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT o.* FROM public.published_offer o
  WHERE (categories IS NULL OR o.category = ANY(categories))
    AND (keyword_pattern IS NULL OR (o.title || ' ' || o.label) ILIKE keyword_pattern)
    AND (pin IS NULL OR pin BETWEEN o.pin_min AND o.pin_max)
    AND (max_cost IS NULL OR o.price_paise + o.delivery_paise <= max_cost)
    AND (power IS NULL OR o.power_w = power)
    AND o.stock > 0 AND o.updated_at >= as_of - interval '72 hours'
$$;

CREATE FUNCTION lock_catalogue_offer(offer_id uuid) RETURNS SETOF published_offer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM public.offer o WHERE o.id = offer_id FOR UPDATE;
  RETURN QUERY SELECT p.* FROM public.published_offer p WHERE p.id = offer_id;
END;
$$;

REVOKE ALL ON FUNCTION catalogue_offers(text[],text,integer,integer,integer,timestamptz), lock_catalogue_offer(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION catalogue_offers(text[],text,integer,integer,integer,timestamptz), lock_catalogue_offer(uuid) TO shop_app;
