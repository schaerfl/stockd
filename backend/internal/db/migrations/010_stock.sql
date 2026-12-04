CREATE TABLE IF NOT EXISTS stock (
  id           CHAR(36)     NOT NULL,
  household_id CHAR(36)     NOT NULL,
  name         VARCHAR(200) NOT NULL,
  quantity     DECIMAL(8,2) NOT NULL DEFAULT 0,
  unit         VARCHAR(20),
  category_id  CHAR(36),
  updated_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_stock_hh_name (household_id, name),
  INDEX idx_stock_hh (household_id),
  CONSTRAINT fk_stock_hh  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  CONSTRAINT fk_stock_cat FOREIGN KEY (category_id)  REFERENCES categories(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
