-- Allow duplicate usernames (drop unique constraint)
ALTER TABLE users DROP INDEX uq_username;

-- Add avatar column (stores relative file path)
ALTER TABLE users ADD COLUMN avatar_path VARCHAR(255) AFTER password_hash