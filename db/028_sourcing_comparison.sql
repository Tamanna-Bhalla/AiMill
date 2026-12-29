ALTER TABLE rfq_invitation ADD COLUMN position integer NOT NULL DEFAULT 1 CHECK (position > 0);

CREATE OR REPLACE FUNCTION sourcing_send(target uuid, suppliers uuid[]) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF cardinality(suppliers)<2 OR cardinality(suppliers) <>
      (SELECT count(*) FROM public.sourcing_suppliers() s WHERE s.id=ANY(suppliers)) THEN
    RETURN false;
  END IF;
  UPDATE public.rfq r SET sent_at=public.sourcing_clock()
  WHERE r.id=target AND r.organization_id=nullif(current_setting('app.org',true),'')::uuid
    AND r.sent_at IS NULL AND r.answer_by>=public.sourcing_clock()+interval '24 hours'
    AND EXISTS (SELECT 1 FROM public.rfq_line l WHERE l.rfq_id=r.id AND l.quantity=
      (SELECT sum(d.quantity) FROM public.rfq_delivery d WHERE d.rfq_id=r.id));
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.rfq_invitation (organization_id,rfq_id,position)
    SELECT s.id,target,s.position FROM unnest(suppliers) WITH ORDINALITY AS s(id,position);
  RETURN true;
END
$$;


DROP FUNCTION sourcing_prices(uuid,boolean);

CREATE FUNCTION sourcing_prices(target uuid, own_only boolean) RETURNS TABLE(
  id uuid, supplier text, supplier_id uuid, reliability integer,
  version integer, submitted_at timestamptz, late boolean, terms jsonb)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT q.id,o.name,o.id,o.reliability_score,q.version,q.submitted_at,q.late,p.terms
  FROM public.rfq r JOIN public.supplier_quote q ON q.rfq_id=r.id
    JOIN public.supplier_quote_price p ON (p.organization_id,p.quote_id)=(q.organization_id,q.id)
    JOIN public.organization o ON o.id=q.organization_id
    JOIN public.rfq_invitation i ON (i.organization_id,i.rfq_id)=(q.organization_id,q.rfq_id)
  WHERE r.id=target AND public.sourcing_clock()>=r.answer_by
    AND CASE WHEN own_only THEN q.organization_id=nullif(current_setting('app.org',true),'')::uuid
      ELSE r.organization_id=nullif(current_setting('app.org',true),'')::uuid AND r.opened_at IS NOT NULL END
  ORDER BY i.position,o.name,q.version DESC,q.id
$$;
REVOKE ALL ON FUNCTION sourcing_prices(uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sourcing_prices(uuid,boolean) TO shop_app;

GRANT SELECT,INSERT ON award TO shop_app;
CREATE INDEX award_rfq ON award (organization_id,rfq_id,created_at DESC);
