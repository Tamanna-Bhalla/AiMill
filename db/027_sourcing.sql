
CREATE TABLE sourcing_member (
  organization_id uuid NOT NULL REFERENCES organization,
  user_id uuid PRIMARY KEY REFERENCES app_user,
  limit_paise bigint NOT NULL CHECK (limit_paise >= 0)
);

CREATE TABLE rfq (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  requester_id uuid NOT NULL REFERENCES app_user,
  reference text NOT NULL DEFAULT ('RFQ-' || upper(substr(gen_random_uuid()::text,1,8))),
  title text NOT NULL,
  created_at timestamptz NOT NULL,
  answer_by timestamptz NOT NULL,
  required_by timestamptz NOT NULL,
  sent_at timestamptz,
  opened_at timestamptz,
  price_weight integer NOT NULL CHECK (price_weight BETWEEN 0 AND 100),
  speed_weight integer NOT NULL CHECK (speed_weight BETWEEN 0 AND 100),
  reliability_weight integer NOT NULL CHECK (reliability_weight BETWEEN 0 AND 100),
  CHECK (required_by > answer_by),
  CHECK (price_weight + speed_weight + reliability_weight = 100),
  UNIQUE (organization_id,id),
  UNIQUE (organization_id,reference)
);

CREATE TABLE rfq_line (
  organization_id uuid NOT NULL REFERENCES organization,
  rfq_id uuid PRIMARY KEY,
  item_key text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  attributes jsonb NOT NULL,
  FOREIGN KEY (organization_id,rfq_id) REFERENCES rfq(organization_id,id)
);

CREATE TABLE rfq_delivery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organization,
  rfq_id uuid NOT NULL,
  destination text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  FOREIGN KEY (organization_id,rfq_id) REFERENCES rfq(organization_id,id)
);

CREATE TABLE rfq_invitation (
  organization_id uuid NOT NULL REFERENCES organization,
  rfq_id uuid NOT NULL REFERENCES rfq,
  PRIMARY KEY (organization_id,rfq_id)
);

CREATE TABLE supplier_quote (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  rfq_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  submitted_at timestamptz NOT NULL,
  late boolean NOT NULL,
  UNIQUE (organization_id,rfq_id,version),
  UNIQUE (organization_id,id),
  FOREIGN KEY (organization_id,rfq_id) REFERENCES rfq_invitation(organization_id,rfq_id)
);

-- No runtime role gets table privileges on these terms.
CREATE TABLE supplier_quote_price (
  organization_id uuid NOT NULL,
  quote_id uuid PRIMARY KEY,
  terms jsonb NOT NULL,
  FOREIGN KEY (organization_id,quote_id) REFERENCES supplier_quote(organization_id,id)
);

CREATE TABLE supplier_question (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  rfq_id uuid NOT NULL,
  question text NOT NULL,
  answer text,
  asked_at timestamptz NOT NULL,
  FOREIGN KEY (organization_id,rfq_id) REFERENCES rfq_invitation(organization_id,rfq_id)
);

CREATE TABLE award (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  rfq_id uuid NOT NULL,
  quote_id uuid NOT NULL REFERENCES supplier_quote,
  reason text NOT NULL,
  exception_reason text,
  total_paise bigint NOT NULL CHECK (total_paise >= 0),
  created_at timestamptz NOT NULL,
  UNIQUE (organization_id,id),
  FOREIGN KEY (organization_id,rfq_id) REFERENCES rfq(organization_id,id)
);
CREATE TABLE approval (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  award_id uuid NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  comment text,
  decided_by uuid REFERENCES app_user,
  FOREIGN KEY (organization_id,award_id) REFERENCES award(organization_id,id),
  UNIQUE (organization_id,id)
);
CREATE TABLE purchase_order (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  award_id uuid NOT NULL UNIQUE,
  number text NOT NULL,
  accepted_terms jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (organization_id,number),
  UNIQUE (organization_id,id),
  FOREIGN KEY (organization_id,award_id) REFERENCES award(organization_id,id)
);
CREATE TABLE goods_receipt (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  accepted integer NOT NULL CHECK (accepted >= 0),
  rejected integer NOT NULL CHECK (rejected >= 0),
  rejection_reason text,
  received_at timestamptz NOT NULL,
  CHECK (accepted + rejected > 0),
  CHECK (rejected = 0 OR nullif(btrim(rejection_reason),'') IS NOT NULL),
  FOREIGN KEY (organization_id,purchase_order_id) REFERENCES purchase_order(organization_id,id)
);

DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['sourcing_member','rfq','rfq_line','rfq_delivery','rfq_invitation',
    'supplier_quote','supplier_quote_price','supplier_question','award','approval','purchase_order','goods_receipt']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('CREATE POLICY sourcing_tenant ON public.%I USING
      (organization_id = nullif(current_setting(''app.org'',true),'''')::uuid)', relation);
  END LOOP;
END
$$;

GRANT SELECT ON sourcing_member TO shop_app;
GRANT SELECT,INSERT ON rfq,rfq_line,rfq_delivery TO shop_app;
GRANT UPDATE (price_weight,speed_weight,reliability_weight) ON rfq TO shop_app;
GRANT SELECT ON rfq_invitation,supplier_quote TO shop_app;

CREATE FUNCTION sourcing_clock() RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.now',true),'')::timestamptz
$$;

CREATE FUNCTION sourcing_lock_weights() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.opened_at IS NOT NULL AND (OLD.price_weight,OLD.speed_weight,OLD.reliability_weight)
      IS DISTINCT FROM (NEW.price_weight,NEW.speed_weight,NEW.reliability_weight) THEN
    RAISE EXCEPTION 'RFQ weights are locked' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER rfq_lock_weights BEFORE UPDATE ON rfq FOR EACH ROW EXECUTE FUNCTION sourcing_lock_weights();

CREATE FUNCTION sourcing_suppliers() RETURNS TABLE(id uuid,name text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT o.id,o.name FROM public.organization o
  WHERE o.status='active' AND o.id<>nullif(current_setting('app.org',true),'')::uuid
    AND EXISTS (SELECT 1 FROM public.app_user u WHERE u.organization_id=o.id
      AND u.roles @> ARRAY['supplier']::text[]) ORDER BY o.name,o.id
$$;

CREATE FUNCTION sourcing_send(target uuid, suppliers uuid[]) RETURNS boolean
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
  INSERT INTO public.rfq_invitation (organization_id,rfq_id) SELECT unnest(suppliers),target;
  RETURN true;
END
$$;

CREATE FUNCTION sourcing_inbox() RETURNS TABLE(
  id uuid, reference text, title text, answer_by timestamptz, required_by timestamptz, quantity integer,
  attributes jsonb, deliveries jsonb, latest_version integer)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT r.id,r.reference,r.title,r.answer_by,r.required_by,l.quantity,l.attributes,
    (SELECT jsonb_agg(jsonb_build_object('destination',d.destination,'quantity',d.quantity) ORDER BY d.destination)
      FROM public.rfq_delivery d WHERE d.rfq_id=r.id),
    (SELECT max(q.version) FROM public.supplier_quote q WHERE q.rfq_id=r.id AND q.organization_id=i.organization_id)
  FROM public.rfq_invitation i JOIN public.rfq r ON r.id=i.rfq_id JOIN public.rfq_line l ON l.rfq_id=r.id
  WHERE i.organization_id=nullif(current_setting('app.org',true),'')::uuid ORDER BY r.answer_by,r.id
$$;

CREATE FUNCTION sourcing_submit(target uuid, submitted_terms jsonb) RETURNS SETOF supplier_quote
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  tenant_id uuid := nullif(current_setting('app.org',true),'')::uuid;
  stamp timestamptz := public.sourcing_clock();
  deadline timestamptz;
  created public.supplier_quote;
BEGIN
  PERFORM 1 FROM public.rfq_invitation WHERE organization_id=tenant_id AND rfq_id=target FOR UPDATE;
  IF NOT FOUND OR stamp IS NULL THEN RETURN; END IF;
  SELECT answer_by INTO STRICT deadline FROM public.rfq WHERE id=target;
  INSERT INTO public.supplier_quote (organization_id,rfq_id,version,submitted_at,late)
    SELECT tenant_id,target,coalesce(max(version),0)+1,stamp,stamp>=deadline
    FROM public.supplier_quote WHERE organization_id=tenant_id AND rfq_id=target
    RETURNING * INTO created;
  INSERT INTO public.supplier_quote_price (organization_id,quote_id,terms)
    VALUES (tenant_id,created.id,submitted_terms);
  RETURN NEXT created;
END
$$;

CREATE FUNCTION sourcing_open(target uuid) RETURNS TABLE(answer_by timestamptz, sealed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  tenant_id uuid := nullif(current_setting('app.org',true),'')::uuid;
  stamp timestamptz := public.sourcing_clock();
  request public.rfq;
BEGIN
  SELECT * INTO request FROM public.rfq r WHERE r.id=target AND r.organization_id=tenant_id
    AND r.sent_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  answer_by := request.answer_by;
  sealed := stamp IS NULL OR stamp<answer_by;
  IF NOT sealed AND request.opened_at IS NULL AND EXISTS
      (SELECT 1 FROM public.supplier_quote q WHERE q.rfq_id=target) THEN
    UPDATE public.rfq SET opened_at=stamp WHERE id=target;
  END IF;
  RETURN NEXT;
END
$$;

CREATE FUNCTION sourcing_prices(target uuid, own_only boolean) RETURNS TABLE(
  id uuid, supplier text, reliability integer, version integer, submitted_at timestamptz, late boolean, terms jsonb)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT q.id,o.name,o.reliability_score,q.version,q.submitted_at,q.late,p.terms
  FROM public.rfq r JOIN public.supplier_quote q ON q.rfq_id=r.id
    JOIN public.supplier_quote_price p ON (p.organization_id,p.quote_id)=(q.organization_id,q.id)
    JOIN public.organization o ON o.id=q.organization_id
  WHERE r.id=target AND public.sourcing_clock()>=r.answer_by
    AND CASE WHEN own_only THEN q.organization_id=nullif(current_setting('app.org',true),'')::uuid
      ELSE r.organization_id=nullif(current_setting('app.org',true),'')::uuid AND r.opened_at IS NOT NULL END
  ORDER BY o.name,q.version DESC,q.id
$$;

CREATE FUNCTION sourcing_questions(target uuid) RETURNS TABLE(id uuid, question text, answer text, asked_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT q.id,q.question,q.answer,q.asked_at
  FROM public.supplier_question q JOIN public.rfq r ON r.id=q.rfq_id
  WHERE r.id=target AND (
    r.organization_id=nullif(current_setting('app.org',true),'')::uuid OR EXISTS (
      SELECT 1 FROM public.rfq_invitation i WHERE i.rfq_id=target
        AND i.organization_id=nullif(current_setting('app.org',true),'')::uuid
        AND (q.answer IS NOT NULL OR i.organization_id=q.organization_id)))
  ORDER BY q.asked_at,q.id
$$;

CREATE FUNCTION sourcing_ask(target uuid, body text) RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  INSERT INTO public.supplier_question (organization_id,rfq_id,question,asked_at)
  SELECT i.organization_id,i.rfq_id,body,public.sourcing_clock()
  FROM public.rfq_invitation i WHERE i.rfq_id=target
    AND i.organization_id=nullif(current_setting('app.org',true),'')::uuid
  RETURNING id
$$;

CREATE FUNCTION sourcing_answer(target uuid, question_id uuid, body text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  UPDATE public.supplier_question q SET answer=body FROM public.rfq r WHERE r.id=target AND q.rfq_id=r.id
    AND q.id=question_id AND r.organization_id=nullif(current_setting('app.org',true),'')::uuid;
  RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION sourcing_suppliers(),sourcing_send(uuid,uuid[]),sourcing_inbox(),
  sourcing_submit(uuid,jsonb),sourcing_open(uuid),sourcing_prices(uuid,boolean),
  sourcing_questions(uuid),sourcing_ask(uuid,text),sourcing_answer(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION sourcing_suppliers(),sourcing_send(uuid,uuid[]),sourcing_inbox(),
  sourcing_submit(uuid,jsonb),sourcing_open(uuid),sourcing_prices(uuid,boolean),
  sourcing_questions(uuid),sourcing_ask(uuid,text),sourcing_answer(uuid,uuid,text) TO shop_app;
