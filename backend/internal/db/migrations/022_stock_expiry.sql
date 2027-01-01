-- expires_on: best-before date of the oldest pack in stock, NULL when none is
-- set. Cleared when the quantity reaches 0, kept when more is bought.
ALTER TABLE stock
  ADD COLUMN expires_on DATE NULL AFTER auto_replenish
