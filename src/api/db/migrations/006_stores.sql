CREATE TABLE IF NOT EXISTS stores (
  id           CHAR(36)     NOT NULL,
  household_id CHAR(36)     NOT NULL,
  name         VARCHAR(100) NOT NULL,
  created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_store_hh_name (household_id, name),
  CONSTRAINT fk_store_hh FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS list_stores (
  list_id  CHAR(36) NOT NULL,
  store_id CHAR(36) NOT NULL,
  PRIMARY KEY (list_id, store_id),
  CONSTRAINT fk_ls_list  FOREIGN KEY (list_id)  REFERENCES lists(id)  ON DELETE CASCADE,
  CONSTRAINT fk_ls_store FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci