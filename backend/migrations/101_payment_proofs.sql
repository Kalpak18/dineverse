-- Optional payment screenshots: the café's (with "I've paid") and DineVerse's
-- (when paying a café). Kept 90 days, then the image is deleted automatically.
ALTER TABLE balance_claims ADD COLUMN IF NOT EXISTS proof_key VARCHAR(300);
ALTER TABLE commission_settlements ADD COLUMN IF NOT EXISTS cafe_proof_key  VARCHAR(300);
ALTER TABLE commission_settlements ADD COLUMN IF NOT EXISTS admin_proof_key VARCHAR(300);
