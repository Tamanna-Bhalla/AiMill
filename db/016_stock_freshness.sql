ALTER TABLE offer ADD COLUMN stock_as_of timestamptz;
UPDATE offer SET stock_as_of=updated_at;
ALTER TABLE offer ALTER COLUMN stock_as_of SET NOT NULL;
CREATE INDEX available_offer_freshness ON offer (stock_as_of) WHERE stock>0;

CREATE OR REPLACE VIEW published_offer AS
  SELECT o.id, p.title, p.category, v.label, v.power_w, org.name AS merchant, o.price_paise,
    o.stock, o.pin_min, o.pin_max, o.delivery_paise, o.delivery_days, o.return_policy, o.updated_at, o.stock_as_of
  FROM offer o
  JOIN variant v ON (v.organization_id, v.id) = (o.organization_id, o.variant_id)
  JOIN product p ON (p.organization_id, p.id) = (v.organization_id, v.product_id)
  JOIN organization org ON org.id = o.organization_id
  WHERE org.status = 'active';

CREATE OR REPLACE FUNCTION catalogue_offers(categories text[], keyword_pattern text, pin integer, max_cost integer,
  power integer, as_of timestamptz) RETURNS SETOF published_offer
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT o.* FROM public.published_offer o
  WHERE (categories IS NULL OR o.category = ANY(categories))
    AND (keyword_pattern IS NULL OR (o.title || ' ' || o.label) ILIKE keyword_pattern)
    AND (pin IS NULL OR pin BETWEEN o.pin_min AND o.pin_max)
    AND (max_cost IS NULL OR o.price_paise + o.delivery_paise <= max_cost)
    AND (power IS NULL OR o.power_w = power)
    AND o.stock > 0 AND o.stock_as_of BETWEEN as_of - interval '72 hours' AND as_of
$$;
