-- Migration 088: small tweaks that matter on a busy floor.
-- receipt_prints: how many times the bill/receipt was printed. 2nd print onwards
--   is marked "DUPLICATE COPY" so a reprint can't be passed off as a new bill.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS receipt_prints INT NOT NULL DEFAULT 0;
-- rush_at: staff flagged this order RUSH — kitchen sorts it first.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS rush_at TIMESTAMPTZ;
-- Google review link printed as a QR on paid receipts.
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS google_review_url VARCHAR(300);
-- Demo mode: at most one sample order per ~15 s per café, whatever the number of devices.
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS demo_last_at TIMESTAMPTZ;

-- Demo orders have source = 'demo' (orders.source added in 086) and are
-- deleted by "Clear demo orders".
CREATE INDEX IF NOT EXISTS idx_orders_demo ON orders (cafe_id) WHERE source = 'demo';
