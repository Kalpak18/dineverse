-- Customer accounts: one login across every DineVerse café.
-- Guests can still order without one (QR dine-in); an account adds order
-- history on any phone, saved details and (later) account-only offers.
CREATE TABLE IF NOT EXISTS customer_accounts (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name           VARCHAR(100) NOT NULL,
  email          VARCHAR(255) NOT NULL,
  phone          VARCHAR(20),
  password_hash  TEXT NOT NULL,
  token_version  INTEGER NOT NULL DEFAULT 1,
  is_active      BOOLEAN NOT NULL DEFAULT true,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at  TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS customer_accounts_email_uq ON customer_accounts (LOWER(email));

ALTER TABLE orders ADD COLUMN IF NOT EXISTS customer_account_id UUID REFERENCES customer_accounts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS orders_customer_account_idx ON orders (customer_account_id, created_at DESC) WHERE customer_account_id IS NOT NULL;
