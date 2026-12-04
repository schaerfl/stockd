ALTER TABLE users DROP INDEX uq_username;
ALTER TABLE users ADD COLUMN avatar_path VARCHAR(255) AFTER password_hash