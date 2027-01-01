CREATE TABLE public_auth_rate (
  organization_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
  peer_hash text NOT NULL,
  minute timestamptz NOT NULL,
  hits integer NOT NULL CHECK (hits BETWEEN 1 AND 31),
  PRIMARY KEY (organization_id,peer_hash,minute)
);
ALTER TABLE public_auth_rate ENABLE ROW LEVEL SECURITY;
CREATE INDEX public_auth_rate_minute ON public_auth_rate(minute);

CREATE FUNCTION take_public_auth_request(peer text,as_of timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  bucket timestamptz := date_trunc('minute',as_of);
  hit_count integer;
BEGIN
  DELETE FROM public.public_auth_rate WHERE minute < bucket-interval '1 minute';
  INSERT INTO public.public_auth_rate(peer_hash,minute,hits) VALUES(peer,bucket,1)
  ON CONFLICT (organization_id,peer_hash,minute) DO UPDATE SET hits=least(public_auth_rate.hits+1,31)
  RETURNING hits INTO hit_count;
  RETURN hit_count<=30;
END
$$;
REVOKE ALL ON FUNCTION take_public_auth_request(text,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION take_public_auth_request(text,timestamptz) TO shop_app;
