-- 1. Reward ladder (replaces first-visit % and every-order %):
--      visit 1  ₹15 off (bill ₹199+)
--      visit 2  unlocks a ₹30 voucher (valid 14 days)
--      visit 3  ₹30 voucher (bill ₹299+)
--      then     stamp card — every 5th visit ₹30 off (bill ₹199+)
--    A visit = a paid order of ₹99+ at a café on a day, counted across all
--    DineVerse cafés. Paid by DineVerse from the offer pool (fees above ₹5 kept
--    per fee) + 30% of profit; stops while less than ₹500 would remain.
-- 2. App fee: takeaway ₹8 under ₹299, ₹12 from ₹299; delivery ₹12; dine-in ₹0.
-- 3. Takeaway advance: the customer pays 50% or 100% to the café's own UPI
--    before the order reaches the kitchen (stops no-show orders).
-- 4. Settlements say which way the money went and how (UPI, bank,
--    subscription credit), so cafés and DineVerse see the same numbers.

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS ladder_key      VARCHAR(16),
  ADD COLUMN IF NOT EXISTS advance_pct     SMALLINT,
  ADD COLUMN IF NOT EXISTS advance_amount  NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS advance_status  VARCHAR(8),      -- due | paid
  ADD COLUMN IF NOT EXISTS advance_utr     VARCHAR(22),
  ADD COLUMN IF NOT EXISTS advance_paid_at TIMESTAMPTZ;

-- One reward per ladder step per customer (cancelled orders give it back)
CREATE UNIQUE INDEX IF NOT EXISTS uq_orders_ladder_key
  ON orders (customer_account_id, ladder_key)
  WHERE ladder_key IS NOT NULL AND status <> 'cancelled';

CREATE INDEX IF NOT EXISTS idx_orders_advance_due
  ON orders (created_at) WHERE advance_status = 'due';

ALTER TABLE service_requests
  ADD COLUMN IF NOT EXISTS is_advance BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE commission_settlements
  ADD COLUMN IF NOT EXISTS net_amount NUMERIC(10,2),   -- + café paid DineVerse, − DineVerse paid café
  ADD COLUMN IF NOT EXISTS method     VARCHAR(24);     -- upi | bank | razorpay | subscription_credit

ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS credit_paise  INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS credit_cutoff TIMESTAMPTZ;

UPDATE platform_settings
   SET value = value
             || jsonb_build_object(
                  'first_visit', COALESCE(value->'first_visit', '{}'::jsonb) || '{"enabled": false}'::jsonb,
                  'saving',      COALESCE(value->'saving', '{}'::jsonb) || '{"enabled": false}'::jsonb,
                  'fees', '{"takeaway_low": 8, "takeaway_high": 12, "takeaway_cutoff": 299, "delivery": 12, "dine_in": 0}'::jsonb,
                  'keep_per_fee', 5,
                  'reserve', 500,
                  'ladder', '{"enabled": true, "first_amount": 15, "first_min": 199, "unlock_amount": 30, "unlock_min": 299, "unlock_days": 14, "stamp_every": 5, "stamp_amount": 30, "stamp_min": 199, "visit_min": 99}'::jsonb
                ),
       description = 'App fees, reward ladder, and the offer pool (fees above the kept share + share of monthly profit)'
 WHERE key = 'growth';
