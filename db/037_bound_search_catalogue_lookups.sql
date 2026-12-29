
-- Resolve catalogue relationships by their existing unique keys when fresh imports lack planner statistics.
CREATE OR REPLACE FUNCTION searchable_catalogue(categories text[],as_of timestamptz) RETURNS SETOF published_offer
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT o.id,p.title,p.category,v.label,v.power_w,org.name,o.price_paise,o.stock,
    o.pin_min,o.pin_max,o.delivery_paise,o.delivery_days,o.return_policy,o.updated_at,o.stock_as_of,
    org.reliability_score,o.free_delivery_from_paise,org.return_cost_paise
  FROM public.offer o
  JOIN LATERAL (
    SELECT v.product_id,v.label,v.power_w FROM public.variant v
    WHERE (v.organization_id,v.id)=(o.organization_id,o.variant_id) LIMIT 1
  ) v ON true
  JOIN LATERAL (
    SELECT p.title,p.category FROM public.product p
    WHERE (p.organization_id,p.id)=(o.organization_id,v.product_id)
      AND (categories IS NULL OR p.category=ANY(categories)) LIMIT 1
  ) p ON true
  JOIN public.organization org ON org.id=o.organization_id
  WHERE org.status='active' AND o.stock>0 AND o.stock_as_of BETWEEN as_of-interval '72 hours' AND as_of
$$;
