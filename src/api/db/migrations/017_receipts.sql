-- Receipts photographed at checkout. The image bytes live on disk under
-- UPLOAD_DIR/receipts/<id>.<ext> (same pattern as avatars); this row carries
-- the OCR-parsed, human-corrected line items and the total spent, so a
-- receipt stays useful even without re-reading the photo.
CREATE TABLE receipts (
  id CHAR(36) PRIMARY KEY,
  household_id CHAR(36) NOT NULL,
  -- Set when the receipt was attached to a list at completion time. NULL for
  -- receipts scanned standalone from the receipt screen.
  list_id CHAR(36) NULL,
  uploaded_by CHAR(36) NOT NULL,
  image_ext VARCHAR(4) NOT NULL DEFAULT 'jpg',
  total DECIMAL(10,2) NULL,
  -- JSON array of { name, quantity, unit, price } — what the household
  -- confirmed after correcting the OCR, not the raw scan.
  items JSON NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  FOREIGN KEY (list_id) REFERENCES lists(id) ON DELETE SET NULL,
  FOREIGN KEY (uploaded_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
