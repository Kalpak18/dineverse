-- Migration 104: demo orders no longer use up the café's real token numbers.
-- A demo order gets 901, 902, … for the day (clearly a sample on the ticket),
-- and the real daily counter is left alone.
CREATE OR REPLACE FUNCTION set_daily_order_number()
RETURNS TRIGGER AS $$
DECLARE
  tz   TEXT;
  zone TEXT;
  d    DATE;
BEGIN
  SELECT NULLIF(timezone, '') INTO tz FROM cafes WHERE id = NEW.cafe_id;
  BEGIN
    -- "Today" in the café's own timezone (default IST)
    zone := COALESCE(tz, 'Asia/Kolkata');
    d := (COALESCE(NEW.created_at, NOW()) AT TIME ZONE zone)::date;
  EXCEPTION WHEN others THEN
    zone := 'Asia/Kolkata';  -- bad tz string
    d := (COALESCE(NEW.created_at, NOW()) AT TIME ZONE zone)::date;
  END;

  IF NEW.source = 'demo' THEN
    SELECT 900 + COUNT(*) + 1 INTO NEW.daily_order_number
      FROM orders
     WHERE cafe_id = NEW.cafe_id AND source = 'demo'
       AND (created_at AT TIME ZONE zone)::date = d;
    RETURN NEW;
  END IF;

  INSERT INTO cafe_daily_counters (cafe_id, day, last_number)
  VALUES (NEW.cafe_id, d, 1)
  ON CONFLICT (cafe_id, day) DO UPDATE SET last_number = cafe_daily_counters.last_number + 1
  RETURNING last_number INTO NEW.daily_order_number;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
