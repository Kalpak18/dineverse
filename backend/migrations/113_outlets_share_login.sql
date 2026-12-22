-- An outlet has the same login email as its main café, so "one email, one
-- account" now counts main cafés only. Adding an outlet always failed before.
CREATE UNIQUE INDEX IF NOT EXISTS cafes_login_email_key ON cafes (email) WHERE parent_cafe_id IS NULL;
ALTER TABLE cafes DROP CONSTRAINT IF EXISTS cafes_email_key;
CREATE INDEX IF NOT EXISTS idx_cafes_email ON cafes (email);

-- Deleting a café for good always failed when it had tables: each table going
-- away tried to write a size log for the café that was just deleted.
CREATE OR REPLACE FUNCTION log_cafe_size() RETURNS trigger AS $$
DECLARE
  cid UUID;
  cnt INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN cid := OLD.cafe_id; ELSE cid := NEW.cafe_id; END IF;
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM cafes WHERE id = cid) THEN RETURN NULL; END IF;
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
