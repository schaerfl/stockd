ALTER TABLE receipts DROP FOREIGN KEY receipts_ibfk_3;
ALTER TABLE receipts MODIFY uploaded_by CHAR(36) NULL;
ALTER TABLE receipts ADD CONSTRAINT fk_receipts_user FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL