ALTER TABLE organization ADD COLUMN reliability_score integer NOT NULL DEFAULT 100 CHECK (reliability_score BETWEEN 0 AND 100);

CREATE OR REPLACE VIEW published_offer AS
  SELECT o.id, p.title, p.category, v.label, v.power_w, org.name AS merchant, o.price_paise,
    o.stock, o.pin_min, o.pin_max, o.delivery_paise, o.delivery_days, o.return_policy, o.updated_at, o.stock_as_of,
    org.reliability_score
  FROM offer o
  JOIN variant v ON (v.organization_id, v.id) = (o.organization_id, o.variant_id)
  JOIN product p ON (p.organization_id, p.id) = (v.organization_id, v.product_id)
  JOIN organization org ON org.id = o.organization_id
  WHERE org.status = 'active';
