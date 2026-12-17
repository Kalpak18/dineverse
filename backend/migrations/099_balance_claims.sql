-- "I've paid" from a café: waits until DineVerse confirms the money arrived,
-- then the balance is cleared (settlement) and a new count starts.
CREATE TABLE IF NOT EXISTS balance_claims (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cafe_id       UUID NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  amount        NUMERIC(10,2) NOT NULL,
  reference     VARCHAR(100),
  method        VARCHAR(10) NOT NULL DEFAULT 'upi',
  status        VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at   TIMESTAMPTZ,
  settlement_id UUID
);
CREATE INDEX IF NOT EXISTS idx_balance_claims_pending ON balance_claims(cafe_id) WHERE status = 'pending';
