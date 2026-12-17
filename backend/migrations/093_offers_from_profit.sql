-- Offers paid from DineVerse's profit, taken straight off the bill.
--   • "Every order" saving: instant % off for logged-in app customers (replaces
--     cashback credits — customers pay less now instead of collecting credits)
--   • Cafés pay nothing for offers: growth fee → 0
--   • Offer budget = profit_share_pct % of this month's profit, where
--     profit = money DineVerse actually received − monthly_costs (server etc.).
--     No profit, no offers.
-- Credits already earned stay spendable; new ones are no longer given.

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS instant_discount NUMERIC(10,2) NOT NULL DEFAULT 0;

UPDATE platform_settings
   SET value = (value - 'monthly_budget')
             || jsonb_build_object(
                  'growth_fee_pct', 0,
                  'profit_share_pct', 30,
                  'monthly_costs', 1300,
                  'saving', '{"enabled": true, "percent": 5, "max": 25, "min_bill": 199}'::jsonb,
                  'cashback', COALESCE(value->'cashback', '{}'::jsonb) || '{"enabled": false}'::jsonb
                ),
       description = 'App fee, first-visit offer, every-order saving, and the share of monthly profit (after running costs) DineVerse spends on offers'
 WHERE key = 'growth';
