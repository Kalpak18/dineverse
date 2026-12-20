-- Who cancelled what, and whether the food had already been served.
-- A cancel after serving keeps DineVerse's fee owed (the meal was eaten),
-- and these columns feed the admin cancellations report.
ALTER TABLE orders      ADD COLUMN IF NOT EXISTS cancelled_by          VARCHAR(100);
ALTER TABLE orders      ADD COLUMN IF NOT EXISTS cancelled_at          TIMESTAMPTZ;
ALTER TABLE orders      ADD COLUMN IF NOT EXISTS cancel_after_served   BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cancelled_by          VARCHAR(100);
CREATE INDEX IF NOT EXISTS idx_orders_cancelled ON orders (cafe_id, cancelled_at) WHERE status = 'cancelled';
