ALTER TABLE items ADD COLUMN store_id CHAR(36) AFTER note;
ALTER TABLE items ADD COLUMN price DECIMAL(8,2) NOT NULL DEFAULT 0 AFTER store_id;
ALTER TABLE items ADD INDEX idx_items_store (store_id);

ALTER TABLE item_history ADD COLUMN store_id CHAR(36) AFTER unit;
ALTER TABLE item_history ADD COLUMN price DECIMAL(8,2) NOT NULL DEFAULT 0 AFTER store_id;
