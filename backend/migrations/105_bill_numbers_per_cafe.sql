-- Migration 105: bill numbers per café.
-- orders.order_number (the bill number, printed as PREFIX-0042 and used in
-- the GST report) came from one sequence shared by every café, so each
-- café's bills skipped numbers whenever another café took an order. GST
-- wants each café's bills numbered in order, without gaps.
--
-- From now on each café has its own counter. Bills already printed keep
-- their numbers: a café's counter continues from its highest bill so far.
-- Demo orders don't use the café's counter (they never become bills).
CREATE TABLE IF NOT EXISTS cafe_bill_counters (
  cafe_id     UUID    PRIMARY KEY REFERENCES cafes(id) ON DELETE CASCADE,
  last_number INTEGER NOT NULL
);

INSERT INTO cafe_bill_counters (cafe_id, last_number)
SELECT cafe_id, MAX(order_number)
  FROM orders
 WHERE source IS DISTINCT FROM 'demo'
 GROUP BY cafe_id
ON CONFLICT (cafe_id) DO NOTHING;

CREATE OR REPLACE FUNCTION set_bill_number()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.source = 'demo' THEN
    RETURN NEW;  -- keeps the shared sequence's number
  END IF;
  INSERT INTO cafe_bill_counters (cafe_id, last_number)
  VALUES (NEW.cafe_id, 1)
  ON CONFLICT (cafe_id) DO UPDATE SET last_number = cafe_bill_counters.last_number + 1
  RETURNING last_number INTO NEW.order_number;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_bill_number ON orders;
CREATE TRIGGER trg_bill_number
  BEFORE INSERT ON orders
  FOR EACH ROW
  EXECUTE FUNCTION set_bill_number();
