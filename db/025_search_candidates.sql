DROP FUNCTION catalogue_offers(text[],text,integer,integer,integer,timestamptz);
CREATE FUNCTION searchable_catalogue(categories text[], as_of timestamptz) RETURNS SETOF published_offer
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT o.* FROM public.published_offer o
  WHERE (categories IS NULL OR o.category=ANY(categories))
    AND o.stock>0 AND o.stock_as_of BETWEEN as_of - interval '72 hours' AND as_of
$$;
REVOKE ALL ON FUNCTION searchable_catalogue(text[],timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION searchable_catalogue(text[],timestamptz) TO shop_app;
