ALTER TABLE stock
  ADD COLUMN min_quantity   DECIMAL(8,2) NULL       AFTER target_quantity,
  ADD COLUMN auto_replenish TINYINT(1) NOT NULL DEFAULT 0 AFTER min_quantity;

ALTER TABLE households
  ADD COLUMN replenish_list_id CHAR(36) NULL AFTER currency,
  ADD CONSTRAINT fk_hh_replenish_list
    FOREIGN KEY (replenish_list_id) REFERENCES lists(id) ON DELETE SET NULL;
