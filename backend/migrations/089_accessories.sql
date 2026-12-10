-- Migration 089: Accessories catalog — hardware that works with DineVerse
-- (receipt printers, UPI soundbox, cash drawer, kitchen display, QR stands…).
-- Managed by the platform admin; shown to café owners/managers. Prices are
-- free text ("₹1,800 approx."); buy_url is an external https link.
CREATE TABLE IF NOT EXISTS accessories (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name                VARCHAR(120) NOT NULL,
  category            VARCHAR(20)  NOT NULL CHECK (category IN
                        ('printer', 'soundbox', 'drawer', 'display', 'qr_stand', 'pos', 'label_printer', 'other')),
  image_url           VARCHAR(500),
  description         VARCHAR(500),
  connection          VARCHAR(12)  NOT NULL DEFAULT 'none' CHECK (connection IN
                        ('bluetooth', 'usb', 'serial', 'network', 'upi', 'display', 'none')),
  compatibility_notes VARCHAR(500),
  price_text          VARCHAR(60),
  buy_url             VARCHAR(500),
  is_featured         BOOLEAN NOT NULL DEFAULT false,
  sort_order          INTEGER NOT NULL DEFAULT 0,
  is_active           BOOLEAN NOT NULL DEFAULT true,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_accessories_active ON accessories (is_active, is_featured DESC, sort_order);

-- Generic starter catalog (no brand claims). Links are Amazon.in searches.
INSERT INTO accessories (name, category, description, connection, compatibility_notes, price_text, buy_url, is_featured, sort_order)
SELECT * FROM (VALUES
  ('58 mm Bluetooth thermal receipt printer', 'printer',
   'Compact battery printer for bills and KOTs. Good for small counters and food trucks.',
   'bluetooth', 'Pick one that says "ESC/POS". BLE models connect directly from Chrome; classic Bluetooth models connect via Android pairing (Chrome 138+) or the RawBT app.',
   '₹1,800 approx.', 'https://www.amazon.in/s?k=58mm+bluetooth+thermal+printer+esc+pos', true, 10),
  ('80 mm USB thermal receipt printer (with auto-cutter)', 'printer',
   'Fast counter printer with wider paper and auto-cut. Has a cash drawer (RJ11) port on most models.',
   'usb', 'ESC/POS. Works over USB from Chrome on a PC or an Android tablet with an OTG cable.',
   '₹4,500 approx.', 'https://www.amazon.in/s?k=80mm+usb+thermal+receipt+printer+auto+cutter', true, 20),
  ('80 mm LAN / Wi-Fi kitchen printer', 'printer',
   'Network printer for the kitchen or bar so KOTs print away from the counter.',
   'network', 'ESC/POS. Print from Android via the RawBT app (network printer), or use the device print screen.',
   '₹6,000 approx.', 'https://www.amazon.in/s?k=80mm+lan+wifi+thermal+printer+esc+pos', false, 30),
  ('UPI payment soundbox', 'soundbox',
   'Announces every UPI payment out loud, so the counter knows the money arrived.',
   'upi', 'Soundboxes follow your UPI ID. Use the same UPI ID in DineVerse Profile and every QR payment is announced. Usually provided by your bank or UPI app.',
   '₹0–1,500 approx. (often free with your UPI provider)', 'https://www.amazon.in/s?k=upi+payment+soundbox', true, 40),
  ('Cash drawer (RJ11, printer-driven)', 'drawer',
   'Lockable cash drawer that opens automatically when the receipt printer tells it to.',
   'none', 'Plugs into the receipt printer''s RJ11 "DK" port (24 V). Turn on "Cash drawer connected" in printer setup.',
   '₹2,500 approx.', 'https://www.amazon.in/s?k=cash+drawer+rj11+pos', false, 50),
  ('Kitchen display (Android TV or tablet)', 'display',
   'Any Android TV or 10-inch tablet can show the DineVerse Kitchen screen — no special hardware.',
   'display', 'Open DineVerse in Chrome, sign in as Kitchen staff and open Kitchen. A wall mount or stand helps.',
   '₹8,000 approx.', 'https://www.amazon.in/s?k=10+inch+android+tablet', false, 60),
  ('Table QR stand / tent (acrylic)', 'qr_stand',
   'Holds the printed table QR so guests can scan, order and pay from their phone.',
   'none', 'Print your table QR codes from Tables in DineVerse and slide them in.',
   '₹150 approx. each', 'https://www.amazon.in/s?k=acrylic+table+qr+code+stand', false, 70),
  ('Android POS terminal with built-in printer', 'pos',
   'All-in-one handheld: Android screen plus a 58 mm printer for taking orders and printing bills at the table.',
   'serial', 'Run DineVerse in Chrome. The built-in printer usually works via the RawBT app or the device print screen; check the seller lists ESC/POS support.',
   '₹9,000 approx.', 'https://www.amazon.in/s?k=android+pos+terminal+with+printer', false, 80),
  ('Barcode / label printer (optional)', 'label_printer',
   'For takeaway labels and packed items. Optional — not needed for orders and bills.',
   'usb', 'Prints from the device print screen. Not used for receipts.',
   '₹5,000 approx.', 'https://www.amazon.in/s?k=thermal+barcode+label+printer', false, 90)
) AS v(name, category, description, connection, compatibility_notes, price_text, buy_url, is_featured, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM accessories);
