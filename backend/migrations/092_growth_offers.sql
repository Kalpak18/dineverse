-- Growth offers (phase 1): DineVerse-funded perks that pull customers into the
-- app for every café visit — dine-in included.
--   • First visit at a café: % off (once per person per café)
--   • Cashback as DineVerse credits, spendable at any DineVerse café
--   • ₹ app fee on app delivery/takeaway (replaces the % platform charge)
--   • Growth fee: café pays a % only on bills where a DineVerse perk was used
-- DineVerse-funded amounts sit in orders.platform_discount_amount, which the
-- café's dues already net off. Settings live in platform_settings('growth').

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS first_visit_discount NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS credits_used         NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS credits_earned       NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS growth_fee           NUMERIC(10,2) NOT NULL DEFAULT 0;

-- Credits ledger: 'earn' when an order is paid, 'use' when spent on an order.
-- A 'use' on an order that is later cancelled simply stops counting.
CREATE TABLE IF NOT EXISTS customer_credits (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  UUID NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
  order_id    UUID REFERENCES orders(id) ON DELETE SET NULL,
  kind        VARCHAR(10) NOT NULL CHECK (kind IN ('earn', 'use', 'adjust')),
  amount      NUMERIC(10,2) NOT NULL CHECK (amount >= 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS customer_credits_order_kind_uq ON customer_credits (order_id, kind) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS customer_credits_account_idx ON customer_credits (account_id, created_at DESC);

INSERT INTO platform_settings (key, value, label, description, is_public) VALUES
  ('growth',
   '{"app_fee": 5,
     "first_visit": {"enabled": true, "percent": 15, "max": 75, "min_bill": 199},
     "cashback": {"enabled": true, "percent": 5, "max_per_order": 50, "max_use_pct": 50, "inactivity_days": 90},
     "growth_fee_pct": 4,
     "monthly_budget": 10000}',
   'Growth offers',
   'App fee on app delivery/takeaway, first-visit offer, cashback credits, growth fee and the monthly DineVerse offer budget (₹)',
   false)
ON CONFLICT (key) DO NOTHING;
