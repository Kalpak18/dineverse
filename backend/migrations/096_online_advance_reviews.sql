-- 1. Takeaway advance through Razorpay: the order reaches the café only after
--    a successful payment. Razorpay Route sends the café its share right away;
--    DineVerse's app fee is taken from that payment (fee_online), so the café
--    owes nothing more for it. Any reward DineVerse gave still nets off the
--    café's balance as before.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS advance_mode VARCHAR(8),                     -- upi | online
  ADD COLUMN IF NOT EXISTS fee_online   NUMERIC(10,2) NOT NULL DEFAULT 0;

-- 2. Reviews: shown publicly on the café's page. Only from a real, paid
--    order; the café can reply once.
ALTER TABLE order_ratings
  ADD COLUMN IF NOT EXISTS customer_name VARCHAR(60),
  ADD COLUMN IF NOT EXISTS order_type    VARCHAR(12),
  ADD COLUMN IF NOT EXISTS reply         TEXT,
  ADD COLUMN IF NOT EXISTS replied_at    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS hidden        BOOLEAN NOT NULL DEFAULT false;

UPDATE order_ratings r
   SET customer_name = o.customer_name, order_type = o.order_type
  FROM orders o
 WHERE o.id = r.order_id AND r.customer_name IS NULL;

CREATE INDEX IF NOT EXISTS idx_order_ratings_cafe_recent
  ON order_ratings (cafe_id, created_at DESC) WHERE hidden = false;
