-- Customers verify their email with a 6-digit code (owners and riders already
-- do). DineVerse savings need a verified email, so one person can't make
-- endless fake accounts to farm first-visit offers.
ALTER TABLE customer_accounts
  ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;

-- Emails sent per day, so the free email plan (100/day, 3,000/month) is never
-- used up by reports and alerts: those stop first, codes always get through.
CREATE TABLE IF NOT EXISTS email_daily (
  day      DATE PRIMARY KEY,
  sent     INT NOT NULL DEFAULT 0,
  skipped  INT NOT NULL DEFAULT 0
);
