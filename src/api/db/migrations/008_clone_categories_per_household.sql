-- Clone global seed categories into each existing household
-- After this, global categories (household_id IS NULL) serve only as templates

INSERT INTO categories (id, household_id, name, emoji, sort_order)
SELECT UUID(), h.id, c.name, c.emoji, c.sort_order
FROM households h
CROSS JOIN categories c
WHERE c.household_id IS NULL
AND NOT EXISTS (
  SELECT 1 FROM categories c2
  WHERE c2.household_id = h.id AND c2.name = c.name
);

-- Migrate items.category_id references from global to household-scoped copies
UPDATE items i
JOIN lists l ON l.id = i.list_id
JOIN categories gc ON gc.id = i.category_id AND gc.household_id IS NULL
JOIN categories hc ON hc.household_id = l.household_id AND hc.name = gc.name AND hc.household_id IS NOT NULL
SET i.category_id = hc.id;

-- Migrate item_history.category_id references from global to household-scoped copies
UPDATE item_history ih
JOIN categories gc ON gc.id = ih.category_id AND gc.household_id IS NULL
JOIN categories hc ON hc.household_id = ih.household_id AND hc.name = gc.name AND hc.household_id IS NOT NULL
SET ih.category_id = hc.id;
