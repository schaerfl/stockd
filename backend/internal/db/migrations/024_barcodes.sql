-- barcodes: what a household calls the product behind a barcode, learned when
-- a scanned item is added. code is an EAN-13 or EAN-8.
CREATE TABLE IF NOT EXISTS barcodes (
  household_id CHAR(36)     NOT NULL,
  code         VARCHAR(13)  NOT NULL,
  name         VARCHAR(200) NOT NULL,
  updated_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (household_id, code),
  CONSTRAINT fk_barcodes_hh FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
