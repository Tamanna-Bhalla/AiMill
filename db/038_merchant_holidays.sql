
CREATE TABLE merchant_holiday (
  organization_id uuid NOT NULL REFERENCES organization,
  holiday_date date NOT NULL,
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 150),
  PRIMARY KEY (organization_id,holiday_date)
);
ALTER TABLE merchant_holiday ENABLE ROW LEVEL SECURITY;
CREATE POLICY merchant_holiday_scope ON merchant_holiday
  USING (organization_id=nullif(current_setting('app.org',true),'')::uuid);
GRANT SELECT ON merchant_holiday TO shop_app;

-- Existing orders keep the acceptance deadline they were given.
ALTER TABLE customer_order ALTER COLUMN accept_by DROP EXPRESSION;
CREATE FUNCTION set_order_calendar_deadline() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  cursor_at timestamp := NEW.created_at AT TIME ZONE 'Asia/Kolkata';
  closes_at timestamp;
  remaining interval := interval '4 hours';
BEGIN
  LOOP
    closes_at := date_trunc('day',cursor_at)+interval '18 hours';
    IF extract(isodow FROM cursor_at)<6 AND cursor_at<closes_at AND NOT EXISTS (
      SELECT 1 FROM public.merchant_holiday WHERE organization_id=NEW.seller_organization_id AND holiday_date=cursor_at::date
    ) THEN
      cursor_at := greatest(cursor_at,date_trunc('day',cursor_at)+interval '9 hours');
      IF closes_at-cursor_at>=remaining THEN
        NEW.accept_by := (cursor_at+remaining) AT TIME ZONE 'Asia/Kolkata';
        RETURN NEW;
      END IF;
      remaining := remaining-(closes_at-cursor_at);
    END IF;
    cursor_at := date_trunc('day',cursor_at)+interval '1 day';
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION set_order_calendar_deadline() FROM PUBLIC;
CREATE TRIGGER customer_order_working_deadline BEFORE INSERT ON customer_order
  FOR EACH ROW EXECUTE FUNCTION set_order_calendar_deadline();
ALTER TABLE customer_order ALTER COLUMN accept_by SET NOT NULL;
