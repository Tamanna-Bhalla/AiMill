
ALTER TABLE award ADD COLUMN quote_snapshot jsonb;
ALTER TABLE award ADD COLUMN review jsonb;
ALTER TABLE approval DROP CONSTRAINT approval_status_check;
ALTER TABLE approval ADD CHECK (status IN ('pending','approved','rejected','superseded'));

CREATE TABLE sourcing_budget (
  organization_id uuid PRIMARY KEY REFERENCES organization,
  lighting_budget_paise bigint NOT NULL CHECK (lighting_budget_paise >= 0)
);

CREATE TABLE sourcing_po_counter (
  organization_id uuid PRIMARY KEY REFERENCES organization,
  next_number integer NOT NULL DEFAULT 1 CHECK (next_number > 0)
);

CREATE TABLE approval_message (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  approval_id uuid NOT NULL,
  author_id uuid NOT NULL REFERENCES app_user,
  message text NOT NULL,
  sent_at timestamptz NOT NULL,
  FOREIGN KEY (organization_id,approval_id) REFERENCES approval(organization_id,id)
);

CREATE TABLE sourcing_invoice (
  organization_id uuid NOT NULL,
  purchase_order_id uuid PRIMARY KEY,
  quantity integer NOT NULL CHECK (quantity > 0),
  recorded_at timestamptz NOT NULL,
  FOREIGN KEY (organization_id,purchase_order_id) REFERENCES purchase_order(organization_id,id)
);

DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['sourcing_budget','sourcing_po_counter','approval_message','sourcing_invoice']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE POLICY sourcing_tenant ON public.%I USING
      (organization_id = nullif(current_setting(''app.org'',true),'''')::uuid)', relation);
  END LOOP;
END
$$;

ALTER TABLE goods_receipt ADD COLUMN request_key uuid;
ALTER TABLE goods_receipt ADD UNIQUE (organization_id,purchase_order_id,request_key);

GRANT SELECT ON sourcing_budget TO shop_app;
GRANT SELECT,INSERT,UPDATE ON sourcing_po_counter TO shop_app;
GRANT SELECT,INSERT ON approval,approval_message,purchase_order,goods_receipt,sourcing_invoice TO shop_app;
GRANT UPDATE (status,comment,decided_by) ON approval TO shop_app;

CREATE FUNCTION sourcing_supplier_orders() RETURNS TABLE(id uuid,number text,created_at timestamptz,buyer text,accepted_terms jsonb)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT p.id,p.number,p.created_at,o.name,p.accepted_terms
  FROM public.purchase_order p JOIN public.award a ON a.id=p.award_id
    JOIN public.supplier_quote q ON q.id=a.quote_id
    JOIN public.organization o ON o.id=p.organization_id
  WHERE q.organization_id=nullif(current_setting('app.org',true),'')::uuid
  ORDER BY p.created_at DESC,p.id
$$;
REVOKE ALL ON FUNCTION sourcing_supplier_orders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sourcing_supplier_orders() TO shop_app;

-- Both revisions and approval decisions lock the RFQ before checking quote versions.
CREATE OR REPLACE FUNCTION sourcing_submit(target uuid, submitted_terms jsonb) RETURNS SETOF supplier_quote
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  tenant_id uuid := nullif(current_setting('app.org',true),'')::uuid;
  stamp timestamptz := public.sourcing_clock();
  deadline timestamptz;
  created public.supplier_quote;
BEGIN
  SELECT r.answer_by INTO deadline FROM public.rfq r JOIN public.rfq_invitation i ON i.rfq_id=r.id
    WHERE i.organization_id=tenant_id AND r.id=target FOR UPDATE OF r;
  IF NOT FOUND OR stamp IS NULL THEN RETURN; END IF;
  INSERT INTO public.supplier_quote (organization_id,rfq_id,version,submitted_at,late)
    SELECT tenant_id,target,coalesce(max(version),0)+1,stamp,stamp>=deadline
    FROM public.supplier_quote WHERE organization_id=tenant_id AND rfq_id=target
    RETURNING * INTO created;
  INSERT INTO public.supplier_quote_price (organization_id,quote_id,terms)
    VALUES (tenant_id,created.id,submitted_terms);
  RETURN NEXT created;
END
$$;

ALTER TABLE audit_event ADD COLUMN sourcing_subject_id uuid;
