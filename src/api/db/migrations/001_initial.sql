CREATE TABLE IF NOT EXISTS users (
  id            CHAR(36)     NOT NULL,
  username      VARCHAR(32)  NOT NULL,
  email         VARCHAR(255) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  totp_secret   VARCHAR(128),
  totp_enabled  TINYINT(1)   NOT NULL DEFAULT 0,
  is_locked     TINYINT(1)   NOT NULL DEFAULT 0,
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_username (username),
  UNIQUE KEY uq_email    (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS households (
  id                CHAR(36)     NOT NULL,
  name              VARCHAR(100) NOT NULL,
  invite_code       CHAR(8)      NOT NULL,
  invite_expires_at DATETIME,
  created_by        CHAR(36)     NOT NULL,
  created_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_invite (invite_code),
  CONSTRAINT fk_hh_user FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS household_members (
  household_id CHAR(36)              NOT NULL,
  user_id      CHAR(36)              NOT NULL,
  role         ENUM('admin','member') NOT NULL DEFAULT 'member',
  joined_at    DATETIME              NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (household_id, user_id),
  INDEX idx_hm_user (user_id),
  CONSTRAINT fk_hm_hh   FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  CONSTRAINT fk_hm_user FOREIGN KEY (user_id)      REFERENCES users(id)      ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS lists (
  id           CHAR(36)                       NOT NULL,
  household_id CHAR(36)                       NOT NULL,
  created_by   CHAR(36)                       NOT NULL,
  name         VARCHAR(100)                   NOT NULL,
  emoji        VARCHAR(8)                     NOT NULL DEFAULT '🛒',
  store        VARCHAR(100),
  share_mode   ENUM('household','selected')   NOT NULL DEFAULT 'household',
  is_archived  TINYINT(1)                     NOT NULL DEFAULT 0,
  created_at   DATETIME                       NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME                       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  INDEX idx_lists_hh (household_id),
  CONSTRAINT fk_lists_hh   FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  CONSTRAINT fk_lists_user FOREIGN KEY (created_by)   REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS list_members (
  list_id  CHAR(36) NOT NULL,
  user_id  CHAR(36) NOT NULL,
  added_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (list_id, user_id),
  CONSTRAINT fk_lm_list FOREIGN KEY (list_id) REFERENCES lists(id) ON DELETE CASCADE,
  CONSTRAINT fk_lm_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS categories (
  id           CHAR(36)    NOT NULL,
  household_id CHAR(36),
  name         VARCHAR(50) NOT NULL,
  emoji        VARCHAR(8)  NOT NULL DEFAULT '🛒',
  sort_order   SMALLINT    NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  INDEX idx_cat_hh (household_id),
  CONSTRAINT fk_cat_hh FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS items (
  id          CHAR(36)      NOT NULL,
  list_id     CHAR(36)      NOT NULL,
  category_id CHAR(36),
  added_by    CHAR(36)      NOT NULL,
  checked_by  CHAR(36),
  name        VARCHAR(200)  NOT NULL,
  quantity    DECIMAL(8,2)  NOT NULL DEFAULT 1,
  unit        VARCHAR(20),
  note        VARCHAR(500),
  is_checked  TINYINT(1)    NOT NULL DEFAULT 0,
  checked_at  DATETIME,
  sort_order  INT           NOT NULL DEFAULT 0,
  created_at  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  INDEX idx_items_list (list_id),
  INDEX idx_items_cat  (category_id),
  CONSTRAINT fk_items_list    FOREIGN KEY (list_id)     REFERENCES lists(id)      ON DELETE CASCADE,
  CONSTRAINT fk_items_cat     FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
  CONSTRAINT fk_items_added   FOREIGN KEY (added_by)    REFERENCES users(id),
  CONSTRAINT fk_items_checked FOREIGN KEY (checked_by)  REFERENCES users(id)      ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS item_history (
  id             CHAR(36)     NOT NULL,
  household_id   CHAR(36)     NOT NULL,
  user_id        CHAR(36)     NOT NULL,
  name           VARCHAR(200) NOT NULL,
  category_id    CHAR(36),
  quantity       DECIMAL(8,2) NOT NULL DEFAULT 1,
  unit           VARCHAR(20),
  bought_count   INT          NOT NULL DEFAULT 1,
  last_bought_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hist_hh_name (household_id, name),
  INDEX idx_hist_hh (household_id),
  CONSTRAINT fk_hist_hh   FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  CONSTRAINT fk_hist_user FOREIGN KEY (user_id)      REFERENCES users(id)      ON DELETE CASCADE,
  CONSTRAINT fk_hist_cat  FOREIGN KEY (category_id)  REFERENCES categories(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
