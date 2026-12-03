CREATE TABLE IF NOT EXISTS login_log (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id        CHAR(36),
  ip_address     VARCHAR(45)     NOT NULL,
  attempted_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  succeeded      TINYINT(1)      NOT NULL DEFAULT 0,
  failure_reason VARCHAR(50),
  user_agent     VARCHAR(512),
  PRIMARY KEY (id),
  INDEX idx_ll_user (user_id, attempted_at),
  INDEX idx_ll_ip   (ip_address, attempted_at),
  CONSTRAINT fk_ll_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
