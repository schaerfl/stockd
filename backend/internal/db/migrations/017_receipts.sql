CREATE TABLE receipts (
  id CHAR(36) PRIMARY KEY,
  household_id CHAR(36) NOT NULL,
  list_id CHAR(36) NULL,
  uploaded_by CHAR(36) NOT NULL,
  image_ext VARCHAR(4) NOT NULL DEFAULT 'jpg',
  total DECIMAL(10,2) NULL,
  items JSON NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  FOREIGN KEY (list_id) REFERENCES lists(id) ON DELETE SET NULL,
  FOREIGN KEY (uploaded_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
