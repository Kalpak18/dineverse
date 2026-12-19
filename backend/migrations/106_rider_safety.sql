-- Migration 106: delivery safety and rider checks.
--
-- 1. Delivery code: every delivery order gets a 4-digit code the customer
--    sees on their order screen. The rider types it in to mark the order
--    delivered, so "delivered" means the food reached the customer.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS delivery_code VARCHAR(4);

CREATE OR REPLACE FUNCTION set_delivery_code()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.order_type = 'delivery' AND NEW.delivery_code IS NULL THEN
    NEW.delivery_code := lpad((floor(random() * 10000))::int::text, 4, '0');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_delivery_code ON orders;
CREATE TRIGGER trg_delivery_code
  BEFORE INSERT ON orders
  FOR EACH ROW
  EXECUTE FUNCTION set_delivery_code();

-- Open delivery orders placed before this get a code too
UPDATE orders SET delivery_code = lpad((floor(random() * 10000))::int::text, 4, '0')
 WHERE order_type = 'delivery' AND delivery_code IS NULL
   AND status NOT IN ('paid', 'cancelled');

-- 2. Rider ID check: riders who sign up themselves give a driving licence
--    (or other ID) number and wait for DineVerse to approve them before
--    they can go online or take orders. Riders already active stay active.
ALTER TABLE cafe_riders
  ADD COLUMN IF NOT EXISTS id_number     VARCHAR(40),
  ADD COLUMN IF NOT EXISTS approved_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS review_note   TEXT;
