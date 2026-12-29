
CREATE FUNCTION read_reported_catalogue_image(report uuid) RETURNS TABLE(content_type text,content bytea)
LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT i.content_type,i.content FROM public.catalogue_image_report r
  JOIN public.catalogue_image i ON i.id=r.image_id
  WHERE r.id=report AND r.decision IS NULL AND i.state='held' AND public.session_is_operator()
$$;
REVOKE ALL ON FUNCTION read_reported_catalogue_image(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_reported_catalogue_image(uuid) TO shop_app;
