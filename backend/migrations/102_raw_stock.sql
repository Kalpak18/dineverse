-- Raw-material stock with recipes.
--   ingredients   what the café buys (milk, paneer, rice), stock in g / ml / pcs
--   recipe_lines  how much of each goes into a dish, a dish size (variant)
--                 or an add-on option
--   stock_moves   every change to stock: purchase, sale, return, waste, count
--
-- Orders take stock out in the database itself, so every way an order is
-- placed (customer app, counter, waiter, offline sync, add items) counts.
-- Stock may go below zero: a sale is never blocked by a miscount.

CREATE TABLE IF NOT EXISTS ingredients (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cafe_id     UUID NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  name        VARCHAR(80)    NOT NULL,
  unit        VARCHAR(4)     NOT NULL CHECK (unit IN ('g', 'ml', 'pcs')),
  stock       NUMERIC(14,3)  NOT NULL DEFAULT 0,
  low_alert   NUMERIC(14,3)  NOT NULL DEFAULT 0 CHECK (low_alert >= 0),
  unit_cost   NUMERIC(12,2)  NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),  -- ₹ per kg / litre / piece
  is_active   BOOLEAN        NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS ingredients_cafe_name_idx ON ingredients (cafe_id, lower(name)) WHERE is_active;
CREATE INDEX IF NOT EXISTS ingredients_cafe_idx ON ingredients (cafe_id);

CREATE TABLE IF NOT EXISTS recipe_lines (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cafe_id            UUID NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  menu_item_id       UUID REFERENCES menu_items(id) ON DELETE CASCADE,
  variant_id         UUID REFERENCES item_variants(id) ON DELETE CASCADE,
  modifier_option_id UUID REFERENCES modifier_options(id) ON DELETE CASCADE,
  ingredient_id      UUID NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  quantity           NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  -- a dish (optionally one size of it) or an add-on option
  CHECK ((menu_item_id IS NOT NULL AND modifier_option_id IS NULL)
      OR (menu_item_id IS NULL AND variant_id IS NULL AND modifier_option_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS recipe_lines_item_idx   ON recipe_lines (menu_item_id);
CREATE INDEX IF NOT EXISTS recipe_lines_option_idx ON recipe_lines (modifier_option_id);
CREATE INDEX IF NOT EXISTS recipe_lines_ingr_idx   ON recipe_lines (ingredient_id);

CREATE TABLE IF NOT EXISTS stock_moves (
  id            BIGSERIAL PRIMARY KEY,
  cafe_id       UUID NOT NULL REFERENCES cafes(id) ON DELETE CASCADE,
  ingredient_id UUID NOT NULL REFERENCES ingredients(id) ON DELETE CASCADE,
  change        NUMERIC(14,3) NOT NULL,
  reason        VARCHAR(10) NOT NULL CHECK (reason IN ('opening', 'purchase', 'sale', 'return', 'waste', 'count', 'adjust')),
  order_id      UUID REFERENCES orders(id) ON DELETE SET NULL,
  order_item_id UUID REFERENCES order_items(id) ON DELETE SET NULL,
  cost          NUMERIC(12,2),          -- money paid, on purchases
  note          VARCHAR(200),
  actor_name    VARCHAR(100),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS stock_moves_ingr_time_idx ON stock_moves (ingredient_id, created_at);
CREATE INDEX IF NOT EXISTS stock_moves_cafe_time_idx ON stock_moves (cafe_id, created_at);
CREATE INDEX IF NOT EXISTS stock_moves_order_idx     ON stock_moves (order_id) WHERE order_id IS NOT NULL;

-- Staff's answer to "Was the food already made?" when cancelling:
-- true = it was made (stays used, counts as waste), false = it wasn't (stock
-- goes back), NULL = not asked (customer cancel, timeouts): decided below.
ALTER TABLE orders      ADD COLUMN IF NOT EXISTS cancel_food_made BOOLEAN;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cancel_food_made BOOLEAN;

-- A new order line takes its recipe out of stock: the dish recipe (the
-- size's own recipe when it has one, else the dish's), plus each add-on's.
CREATE OR REPLACE FUNCTION dv_stock_take() RETURNS trigger AS $$
DECLARE
  o RECORD;
BEGIN
  SELECT cafe_id, source INTO o FROM orders WHERE id = NEW.order_id;
  IF o.cafe_id IS NULL OR o.source = 'demo' OR NEW.item_status = 'cancelled' THEN
    RETURN NEW;
  END IF;
  BEGIN
    WITH lines AS (
      SELECT r.ingredient_id, r.quantity * NEW.quantity AS qty
        FROM recipe_lines r
       WHERE r.menu_item_id = NEW.menu_item_id
         AND (
           (NEW.variant_id IS NOT NULL AND r.variant_id = NEW.variant_id)
           OR (r.variant_id IS NULL AND NOT EXISTS (
                SELECT 1 FROM recipe_lines v
                 WHERE NEW.variant_id IS NOT NULL AND v.menu_item_id = NEW.menu_item_id AND v.variant_id = NEW.variant_id))
         )
      UNION ALL
      SELECT r.ingredient_id, r.quantity * NEW.quantity
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.selected_modifiers) = 'array'
                                       THEN NEW.selected_modifiers ELSE '[]'::jsonb END) m
        JOIN recipe_lines r ON r.modifier_option_id::text = m->>'option_id'
    ), used AS (
      SELECT l.ingredient_id, SUM(l.qty) AS qty
        FROM lines l JOIN ingredients i ON i.id = l.ingredient_id AND i.cafe_id = o.cafe_id
       GROUP BY l.ingredient_id
    ), moved AS (
      INSERT INTO stock_moves (cafe_id, ingredient_id, change, reason, order_id, order_item_id)
      SELECT o.cafe_id, ingredient_id, -qty, 'sale', NEW.order_id, NEW.id FROM used
      RETURNING ingredient_id, change
    )
    UPDATE ingredients i SET stock = i.stock + m.change, updated_at = NOW()
      FROM moved m WHERE i.id = m.ingredient_id;
  EXCEPTION WHEN OTHERS THEN
    -- Stock keeping must never stop a sale
    RAISE WARNING 'stock take failed for order item %: %', NEW.id, SQLERRM;
  END;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS order_items_stock_take ON order_items;
CREATE TRIGGER order_items_stock_take AFTER INSERT ON order_items
  FOR EACH ROW EXECUTE FUNCTION dv_stock_take();

-- Puts back what an order (or one line of it) took, if it was never cooked.
-- Safe to call twice: only what is still out comes back.
CREATE OR REPLACE FUNCTION dv_stock_give_back(p_order UUID, p_item UUID) RETURNS void AS $$
  WITH out_now AS (
    SELECT cafe_id, ingredient_id, order_item_id, -SUM(change) AS qty
      FROM stock_moves
     WHERE order_id = p_order AND (p_item IS NULL OR order_item_id = p_item)
       AND reason IN ('sale', 'return')
     GROUP BY cafe_id, ingredient_id, order_item_id
    HAVING SUM(change) < 0
  ), moved AS (
    INSERT INTO stock_moves (cafe_id, ingredient_id, change, reason, order_id, order_item_id)
    SELECT cafe_id, ingredient_id, qty, 'return', p_order, order_item_id FROM out_now
    RETURNING ingredient_id, change
  )
  UPDATE ingredients i SET stock = i.stock + s.change, updated_at = NOW()
    FROM (SELECT ingredient_id, SUM(change) AS change FROM moved GROUP BY ingredient_id) s
   WHERE i.id = s.ingredient_id;
$$ LANGUAGE sql;

-- Without an answer: cooked = the kitchen started it, or the order had moved
-- past the counter. Cooked food that is cancelled stays used (waste in reports).
-- Lines cancelled one by one were settled by their own trigger.
CREATE OR REPLACE FUNCTION dv_stock_order_cancelled() RETURNS trigger AS $$
DECLARE
  it RECORD;
BEGIN
  IF NEW.cancel_food_made IS TRUE THEN RETURN NEW; END IF;
  IF NEW.cancel_food_made IS NULL AND OLD.status IN ('preparing', 'ready', 'served', 'paid') THEN RETURN NEW; END IF;
  FOR it IN SELECT id FROM order_items
             WHERE order_id = NEW.id
               AND (item_status = 'pending' OR (NEW.cancel_food_made IS FALSE AND item_status <> 'cancelled')) LOOP
    PERFORM dv_stock_give_back(NEW.id, it.id);
  END LOOP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS orders_stock_give_back ON orders;
CREATE TRIGGER orders_stock_give_back AFTER UPDATE OF status ON orders
  FOR EACH ROW WHEN (NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled')
  EXECUTE FUNCTION dv_stock_order_cancelled();

CREATE OR REPLACE FUNCTION dv_stock_item_cancelled() RETURNS trigger AS $$
DECLARE
  st TEXT;
BEGIN
  IF NEW.cancel_food_made IS TRUE THEN RETURN NEW; END IF;
  IF NEW.cancel_food_made IS NULL THEN
    IF OLD.item_status IN ('preparing', 'ready', 'served') THEN RETURN NEW; END IF;
    SELECT status INTO st FROM orders WHERE id = NEW.order_id;
    IF st IN ('preparing', 'ready', 'served', 'paid') THEN RETURN NEW; END IF;
  END IF;
  PERFORM dv_stock_give_back(NEW.order_id, NEW.id);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS order_items_stock_give_back ON order_items;
CREATE TRIGGER order_items_stock_give_back AFTER UPDATE OF item_status ON order_items
  FOR EACH ROW WHEN (NEW.item_status = 'cancelled' AND OLD.item_status IS DISTINCT FROM 'cancelled')
  EXECUTE FUNCTION dv_stock_item_cancelled();
