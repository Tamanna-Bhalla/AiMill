
ALTER TABLE rfq_line ADD CHECK (
  CASE WHEN jsonb_typeof(attributes)='array' THEN jsonb_array_length(attributes)>=3 ELSE false END
);

CREATE FUNCTION sourcing_check_delivery_sum() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  target uuid;
BEGIN
  FOR target IN SELECT DISTINCT id FROM unnest(ARRAY[
    CASE WHEN TG_OP<>'INSERT' THEN OLD.rfq_id END,
    CASE WHEN TG_OP<>'DELETE' THEN NEW.rfq_id END
  ]) AS targets(id) WHERE id IS NOT NULL
  LOOP
    IF EXISTS (
      SELECT 1 FROM public.rfq_line l WHERE l.rfq_id=target AND l.quantity<>coalesce(
        (SELECT sum(d.quantity) FROM public.rfq_delivery d
          WHERE (d.organization_id,d.rfq_id)=(l.organization_id,l.rfq_id)),0)
    ) THEN
      RAISE EXCEPTION 'RFQ delivery quantities must add up to the line quantity' USING ERRCODE='23514';
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER rfq_line_delivery_sum AFTER INSERT OR UPDATE OR DELETE ON rfq_line
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sourcing_check_delivery_sum();
CREATE CONSTRAINT TRIGGER rfq_delivery_line_sum AFTER INSERT OR UPDATE OR DELETE ON rfq_delivery
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sourcing_check_delivery_sum();
