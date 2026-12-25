-- category_order: the categories in the order a shopper passes them in this
-- store, as a JSON array of category ids. NULL: the household's usual order.
-- Ids of deleted categories may linger and are ignored.
ALTER TABLE stores
  ADD COLUMN category_order JSON NULL AFTER name
