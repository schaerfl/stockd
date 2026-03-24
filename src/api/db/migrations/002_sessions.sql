CREATE TABLE IF NOT EXISTS sessions (
  id             CHAR(36)    NOT NULL,
  user_id        CHAR(36)    NOT NULL,
  ip_address     VARCHAR(45),
  user_agent     VARCHAR(512),
  is_pending_2fa TINYINT(1)  NOT NULL DEFAULT 0,
  expires_at     DATETIME    NOT NULL,
  last_seen_at   DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at     DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  INDEX idx_sess_user    (user_id),
  INDEX idx_sess_expires (expires_at),
  CONSTRAINT fk_sess_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
