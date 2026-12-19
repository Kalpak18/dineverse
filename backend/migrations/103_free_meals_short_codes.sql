-- Free orders and dish short codes.
--   comp_type  'staff' = staff meal, 'guest' = on the house (complimentary).
--              Charged nothing: items keep their menu value in total_amount,
--              all of it as discount_amount, no GST, final_amount 0.
--              Only the owner or a manager can make one; comp_by says who.
--   short_code what the counter types to add a dish fast (e.g. 12, CC).
ALTER TABLE orders ADD COLUMN IF NOT EXISTS comp_type VARCHAR(10) CHECK (comp_type IN ('staff', 'guest'));
ALTER TABLE orders ADD COLUMN IF NOT EXISTS comp_note VARCHAR(100);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS comp_by   VARCHAR(100);
CREATE INDEX IF NOT EXISTS orders_comp_idx ON orders (cafe_id, created_at) WHERE comp_type IS NOT NULL;

ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS short_code VARCHAR(10);
CREATE UNIQUE INDEX IF NOT EXISTS menu_items_short_code_idx
  ON menu_items (cafe_id, lower(short_code)) WHERE short_code IS NOT NULL;
