CREATE TABLE IF NOT EXISTS invite_links (
  id            CHAR(36)   NOT NULL,
  household_id  CHAR(36)   NOT NULL,
  invite_code   CHAR(8)    NOT NULL,
  created_by    CHAR(36)   NOT NULL,
  created_at    DATETIME   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at    DATETIME   NOT NULL,
  PRIMARY KEY (id),
  INDEX idx_invite_link_hh (household_id),
  CONSTRAINT fk_invite_link_hh   FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  CONSTRAINT fk_invite_link_user FOREIGN KEY (created_by)   REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci