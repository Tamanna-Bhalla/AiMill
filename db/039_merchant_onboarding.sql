
CREATE TABLE merchant_profile (
  organization_id uuid PRIMARY KEY REFERENCES organization,
  owner_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'registered' CHECK (state IN ('registered','details_complete','under_review','active','paused','closed')),
  legal_name text,
  trade_name text NOT NULL,
  gstin text,
  shop_address text,
  pin text,
  verified_email_at timestamptz,
  verified_phone_at timestamptz,
  email citext NOT NULL,
  phone text NOT NULL,
  delivery jsonb,
  review_note text,
  review_flags text[] NOT NULL DEFAULT '{}',
  FOREIGN KEY(organization_id,owner_id) REFERENCES app_user(organization_id,id)
);
CREATE INDEX merchant_gstin ON merchant_profile(gstin) WHERE gstin IS NOT NULL;

CREATE TABLE merchant_challenge (
  organization_id uuid NOT NULL REFERENCES merchant_profile,
  purpose text NOT NULL CHECK (purpose IN ('email','phone','settlement')),
  code_hash text NOT NULL,
  context text NOT NULL DEFAULT '',
  expires_at timestamptz NOT NULL,
  issued_at timestamptz NOT NULL,
  PRIMARY KEY (organization_id,purpose)
);

CREATE TABLE merchant_document (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES merchant_profile,
  content_type text NOT NULL CHECK (content_type IN ('image/png','image/jpeg','application/pdf')),
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 2097152),
  created_at timestamptz NOT NULL
);
CREATE INDEX merchant_document_recent ON merchant_document(organization_id,created_at DESC);

CREATE FUNCTION session_is_operator() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS(SELECT 1 FROM public.app_user u WHERE u.organization_id=nullif(current_setting('app.org',true),'')::uuid
    AND u.id=nullif(current_setting('app.actor',true),'')::uuid AND 'operator'=ANY(u.roles))
$$;
REVOKE ALL ON FUNCTION session_is_operator() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION session_is_operator() TO shop_app;

ALTER TABLE merchant_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant_challenge ENABLE ROW LEVEL SECURITY;
ALTER TABLE merchant_document ENABLE ROW LEVEL SECURITY;
CREATE POLICY merchant_profile_self ON merchant_profile USING (
  organization_id=nullif(current_setting('app.org',true),'')::uuid
);
CREATE POLICY merchant_profile_review ON merchant_profile FOR SELECT USING (public.session_is_operator());
CREATE POLICY merchant_challenge_self ON merchant_challenge USING (
  organization_id=nullif(current_setting('app.org',true),'')::uuid
);
CREATE POLICY merchant_document_self ON merchant_document USING (
  organization_id=nullif(current_setting('app.org',true),'')::uuid
);
CREATE POLICY merchant_document_review ON merchant_document FOR SELECT USING (public.session_is_operator());
GRANT SELECT ON merchant_profile TO shop_app;
GRANT UPDATE (legal_name,gstin,shop_address,pin,state,verified_email_at,verified_phone_at,delivery,review_note)
  ON merchant_profile TO shop_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON merchant_challenge TO shop_app;
GRANT SELECT,INSERT ON merchant_document TO shop_app;

CREATE FUNCTION register_merchant_account(name text,shop text,account_email citext,phone_number text,hash text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  scope uuid;
  owner uuid;
BEGIN
  INSERT INTO public.organization(name) VALUES(shop) RETURNING id INTO scope;
  INSERT INTO public.app_user(organization_id,email,full_name,password_hash,roles)
    VALUES(scope,account_email,name,hash,ARRAY['merchant_owner']) RETURNING id INTO owner;
  INSERT INTO public.merchant_profile(organization_id,owner_id,trade_name,email,phone)
    VALUES(scope,owner,shop,account_email,phone_number);
  RETURN scope;
END
$$;

CREATE FUNCTION submit_merchant_profile(target uuid,actor uuid,trace text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  profile public.merchant_profile;
  marks text[] := '{}';
BEGIN
  SELECT * INTO profile FROM public.merchant_profile WHERE organization_id=target AND owner_id=actor
    AND organization_id=nullif(current_setting('app.org',true),'')::uuid FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF profile.state<>'details_complete' OR profile.verified_email_at IS NULL OR profile.verified_phone_at IS NULL OR
    profile.legal_name IS NULL OR profile.shop_address IS NULL OR profile.delivery IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.merchant_document WHERE organization_id=target
    ) THEN RETURN 'DETAILS_REQUIRED'; END IF;
  IF profile.gstin IS NOT NULL AND EXISTS(SELECT 1 FROM public.merchant_profile WHERE gstin=profile.gstin AND organization_id<>target)
    THEN marks:=array_append(marks,'DUPLICATE_GSTIN'); END IF;
  IF lower(profile.legal_name)<>lower(profile.trade_name) THEN marks:=array_append(marks,'NAME_DIFFERS'); END IF;
  UPDATE public.merchant_profile SET state='under_review',review_flags=marks,review_note=NULL WHERE organization_id=target;
  INSERT INTO public.audit_event(organization_id,actor_id,action,request_id) VALUES(target,actor,'merchant.submit',trace);
  RETURN 'OK';
END
$$;

CREATE FUNCTION review_merchant(target uuid,decision text,note text,trace text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  profile public.merchant_profile;
  actor uuid := nullif(current_setting('app.actor',true),'')::uuid;
BEGIN
  IF NOT public.session_is_operator() THEN RETURN 'NOT_FOUND'; END IF;
  SELECT * INTO profile FROM public.merchant_profile WHERE organization_id=target FOR UPDATE;
  IF NOT FOUND THEN RETURN 'NOT_FOUND'; END IF;
  IF profile.state<>'under_review' OR decision NOT IN ('approve','return') THEN RETURN 'MERCHANT_STATE'; END IF;
  IF decision='approve' AND profile.gstin IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(profile.gstin,6));
    IF EXISTS(SELECT 1 FROM public.merchant_profile WHERE gstin=profile.gstin AND organization_id<>target
      AND state IN ('active','paused')) THEN RETURN 'DUPLICATE_GSTIN'; END IF;
  END IF;
  UPDATE public.merchant_profile SET state=CASE WHEN decision='approve' THEN 'active' ELSE 'details_complete' END,
    review_note=note WHERE organization_id=target;
  INSERT INTO public.audit_event(organization_id,actor_id,action,request_id) VALUES(target,actor,'merchant.review.'||decision,trace);
  RETURN 'OK';
END
$$;

CREATE FUNCTION set_seller_return_cost(cost integer,actor uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
  UPDATE public.organization o SET return_cost_paise=cost FROM public.app_user u
  WHERE u.organization_id=o.id AND o.id=nullif(current_setting('app.org',true),'')::uuid
    AND u.id=actor AND 'merchant_owner'=ANY(u.roles) RETURNING true
$$;
REVOKE ALL ON FUNCTION register_merchant_account(text,text,citext,text,text),submit_merchant_profile(uuid,uuid,text),
  review_merchant(uuid,text,text,text),set_seller_return_cost(integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION register_merchant_account(text,text,citext,text,text),submit_merchant_profile(uuid,uuid,text),
  review_merchant(uuid,text,text,text),set_seller_return_cost(integer,uuid) TO shop_app;

CREATE OR REPLACE VIEW published_offer AS
  SELECT o.id,p.title,p.category,v.label,v.power_w,org.name AS merchant,o.price_paise,o.stock,
    o.pin_min,o.pin_max,o.delivery_paise,o.delivery_days,o.return_policy,o.updated_at,o.stock_as_of,
    org.reliability_score,o.free_delivery_from_paise,org.return_cost_paise
  FROM offer o JOIN variant v ON (v.organization_id,v.id)=(o.organization_id,o.variant_id)
  JOIN product p ON (p.organization_id,p.id)=(v.organization_id,v.product_id)
  JOIN organization org ON org.id=o.organization_id
  LEFT JOIN merchant_profile m ON m.organization_id=org.id
  WHERE org.status='active' AND (m.organization_id IS NULL OR m.state='active');

CREATE FUNCTION require_active_order_seller() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE seller_state text;
BEGIN
  SELECT state INTO seller_state FROM public.merchant_profile WHERE organization_id=NEW.seller_organization_id FOR SHARE;
  IF FOUND AND seller_state<>'active' THEN RAISE EXCEPTION USING ERRCODE='P0001',MESSAGE='OFFER_CHANGED'; END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION require_active_order_seller() FROM PUBLIC;
CREATE TRIGGER order_active_seller BEFORE INSERT ON customer_order
  FOR EACH ROW EXECUTE FUNCTION require_active_order_seller();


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
  LEFT JOIN public.merchant_profile m ON m.organization_id=org.id
  WHERE (m.organization_id IS NULL OR m.state='active') AND org.status='active' AND o.stock>0 AND o.stock_as_of BETWEEN as_of-interval '72 hours' AND as_of
$$;

