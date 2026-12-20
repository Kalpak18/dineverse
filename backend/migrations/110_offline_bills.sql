-- A sale billed while the counter had no internet keeps the bill number that
-- was printed (offline_ref, e.g. OFF-K7-3) and the time it really happened
-- (offline_at; created_at is set to it too, so daily and GST reports put the
-- sale on the right day even when it syncs later).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS offline_ref VARCHAR(40);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS offline_at  TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_orders_offline_ref ON orders (cafe_id, offline_ref) WHERE offline_ref IS NOT NULL;
