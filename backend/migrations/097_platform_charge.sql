-- Platform charge for cafés: free for the first 3 months, then a share of
-- food sales by size (tables). Settled monthly together with the app fees
-- the café holds and the DineVerse rewards credited to it.

-- Admin can extend a café's free period; NULL = joined + 3 months
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS platform_free_until DATE;

CREATE TABLE IF NOT EXISTS platform_charges (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cafe_id       UUID NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  month         DATE NOT NULL,                 -- first day of the month (IST)
  tables        INTEGER NOT NULL DEFAULT 0,
  pct           NUMERIC(5,2) NOT NULL,
  cap           NUMERIC(10,2) NOT NULL,
  sales         NUMERIC(12,2) NOT NULL DEFAULT 0, -- food sales after the free period, before tax
  amount        NUMERIC(10,2) NOT NULL DEFAULT 0,
  status        VARCHAR(10) NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'settled', 'waived')),
  settled_at    TIMESTAMPTZ,
  settlement_id UUID,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (cafe_id, month)
);
CREATE INDEX IF NOT EXISTS idx_platform_charges_due ON platform_charges(cafe_id) WHERE status = 'due';

INSERT INTO platform_settings (key, value) VALUES ('platform_charge', '{
  "free_months": 3,
  "tiers": [
    {"label": "Café",             "max_tables": 8,    "pct": 2, "cap": 1499},
    {"label": "Restaurant",       "max_tables": 20,   "pct": 3, "cap": 2999},
    {"label": "Large restaurant", "max_tables": null, "pct": 4, "cap": 4999}
  ]
}'::jsonb) ON CONFLICT (key) DO NOTHING;
