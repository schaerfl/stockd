ALTER TABLE households ADD COLUMN currency CHAR(3) NOT NULL DEFAULT 'EUR' AFTER archive_days;
ALTER TABLE stock ADD COLUMN target_quantity DECIMAL(8,2) NULL AFTER quantity;
