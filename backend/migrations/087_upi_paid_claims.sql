-- Migration 087: "I've paid by UPI" from the customer's phone.
-- The customer pays the café's UPI QR (exact amount) and sends the 12-digit
-- UPI reference (UTR). The cashier checks their UPI app / soundbox and taps
-- Received (the order is marked paid by UPI) or Not received.
ALTER TABLE service_requests DROP CONSTRAINT IF EXISTS service_requests_type_check;
ALTER TABLE service_requests ADD CONSTRAINT service_requests_type_check CHECK (type IN ('waiter', 'bill', 'paid'));

ALTER TABLE service_requests ADD COLUMN IF NOT EXISTS amount NUMERIC(10,2);
ALTER TABLE service_requests ADD COLUMN IF NOT EXISTS utr VARCHAR(22);
-- received | not_received (only for 'paid' claims, once handled)
ALTER TABLE service_requests ADD COLUMN IF NOT EXISTS resolution VARCHAR(14);

-- A UPI reference can settle only one order per café
CREATE UNIQUE INDEX IF NOT EXISTS uq_service_requests_utr_received
  ON service_requests (cafe_id, utr) WHERE type = 'paid' AND resolution = 'received';
