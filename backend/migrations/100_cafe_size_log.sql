-- Platform charge size = the MOST active tables a café had during the month,
-- so switching tables off near month end can't drop it to a cheaper tier.
CREATE TABLE IF NOT EXISTS cafe_size_log (
  cafe_id    UUID NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  month      DATE NOT NULL,
  max_tables INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (cafe_id, month)
);

CREATE OR REPLACE FUNCTION log_cafe_size() RETURNS trigger AS $$
DECLARE
  cid UUID;
  cnt INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN cid := OLD.cafe_id; ELSE cid := NEW.cafe_id; END IF;
  SELECT COUNT(*) INTO cnt FROM cafe_tables WHERE cafe_id = cid AND is_active;
  -- A table just removed or switched off still counted until now
  IF TG_OP = 'DELETE' AND OLD.is_active THEN cnt := cnt + 1; END IF;
  IF TG_OP = 'UPDATE' AND OLD.is_active AND NOT NEW.is_active THEN cnt := cnt + 1; END IF;
  INSERT INTO cafe_size_log (cafe_id, month, max_tables)
  VALUES (cid, DATE_TRUNC('month', NOW() AT TIME ZONE 'Asia/Kolkata')::date, cnt)
  ON CONFLICT (cafe_id, month) DO UPDATE SET max_tables = GREATEST(cafe_size_log.max_tables, EXCLUDED.max_tables);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_cafe_size_log ON cafe_tables;
CREATE TRIGGER trg_cafe_size_log AFTER INSERT OR UPDATE OF is_active OR DELETE ON cafe_tables
  FOR EACH ROW EXECUTE FUNCTION log_cafe_size();

-- Start this month from today's count
INSERT INTO cafe_size_log (cafe_id, month, max_tables)
SELECT c.id, DATE_TRUNC('month', NOW() AT TIME ZONE 'Asia/Kolkata')::date,
       (SELECT COUNT(*) FROM cafe_tables t WHERE t.cafe_id = c.id AND t.is_active)
  FROM cafes c
ON CONFLICT (cafe_id, month) DO NOTHING;
