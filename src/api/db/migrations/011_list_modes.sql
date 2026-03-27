ALTER TABLE households ADD COLUMN list_mode ENUM('static','rotating') NOT NULL DEFAULT 'rotating' AFTER name;
ALTER TABLE households ADD COLUMN archive_days INT NOT NULL DEFAULT 30 AFTER list_mode;

ALTER TABLE lists ADD COLUMN archived_at DATETIME AFTER is_archived;
