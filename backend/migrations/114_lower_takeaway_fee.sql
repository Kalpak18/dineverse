-- App takeaway fee: ₹4 under ₹299, ₹6 from ₹299 (was ₹8 / ₹12).
-- Delivery stays ₹12, dine-in ₹0. Keeps any other admin settings.
UPDATE platform_settings
   SET value = jsonb_set(jsonb_set(value, '{fees,takeaway_low}', '4'), '{fees,takeaway_high}', '6')
 WHERE key = 'growth' AND value ? 'fees';
