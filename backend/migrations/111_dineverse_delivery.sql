-- DineVerse delivery: a café delivers with its own riders ('self') or with
-- DineVerse riders ('dineverse'), never both (one column, one value).
-- DineVerse sets the price of its deliveries (platform_settings 'dv_delivery'):
-- delivery fee by distance, a handling charge and a platform charge. The rider
-- earns the delivery fee + handling + tip. The café collects everything (UPI
-- before cooking) and owes the rider's part to DineVerse in its balance
-- (orders.dv_due); DineVerse pays riders (rider_earnings.dv).
ALTER TABLE cafes DROP CONSTRAINT IF EXISTS cafes_delivery_mode_check;
UPDATE cafes SET delivery_mode = 'self' WHERE delivery_mode IS NULL OR delivery_mode NOT IN ('self', 'dineverse');
ALTER TABLE cafes ALTER COLUMN delivery_mode SET DEFAULT 'self';
ALTER TABLE cafes ADD CONSTRAINT cafes_delivery_mode_check CHECK (delivery_mode IN ('self', 'dineverse'));

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS dv_delivery    BOOLEAN       NOT NULL DEFAULT FALSE, -- delivered by DineVerse riders
  ADD COLUMN IF NOT EXISTS handling_fee   NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dv_fee_waived  NUMERIC(10,2) NOT NULL DEFAULT 0,     -- first delivery free (DineVerse pays)
  ADD COLUMN IF NOT EXISTS dv_due         NUMERIC(10,2) NOT NULL DEFAULT 0,     -- rider money the café collected
  ADD COLUMN IF NOT EXISTS rider_pay      NUMERIC(10,2) NOT NULL DEFAULT 0,     -- what the DineVerse rider earns (before tip)
  ADD COLUMN IF NOT EXISTS dv_alerted_at  TIMESTAMPTZ;                          -- "no rider yet" alert sent

CREATE INDEX IF NOT EXISTS idx_orders_dv_waiting ON orders (created_at)
  WHERE dv_delivery AND rider_id IS NULL AND delivery_status = 'pending';

ALTER TABLE rider_earnings
  ADD COLUMN IF NOT EXISTS dv      BOOLEAN NOT NULL DEFAULT FALSE,  -- DineVerse pays this rider
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

INSERT INTO platform_settings (key, value) VALUES ('dv_delivery', '{
  "base_fee": 15, "base_km": 2, "per_km": 5, "max_km": 7,
  "handling": 3, "platform": 6,
  "first_free": true,
  "search_mins": 3, "alert_mins": 8
}'::jsonb) ON CONFLICT (key) DO NOTHING;
