# Database Schema

Engine: MySQL 8.0. All tables use `InnoDB` with `utf8mb4` character set and `utf8mb4_unicode_ci` collation unless noted otherwise.

---

## Tables

### users

Stores registered user accounts.

| Column       | Type                         | Constraints                  | Description                              |
|--------------|------------------------------|------------------------------|------------------------------------------|
| id           | BIGINT UNSIGNED              | PK, AUTO_INCREMENT           | Surrogate primary key                    |
| username     | VARCHAR(64)                  | NOT NULL                     | Display name                             |
| email        | VARCHAR(255)                 | NOT NULL, UNIQUE             | Login identifier                         |
| password     | VARCHAR(255)                 | NOT NULL                     | Argon2id hash                            |
| totp_secret  | TEXT                         | NULL                         | AES-256-GCM encrypted TOTP secret        |
| totp_enabled | TINYINT(1)                   | NOT NULL, DEFAULT 0          | Whether 2FA is active                    |
| created_at   | DATETIME                     | NOT NULL, DEFAULT NOW()      | Account creation timestamp               |
| updated_at   | DATETIME                     | NOT NULL, DEFAULT NOW()      | Last update timestamp                    |

---

### sessions

Server-side session store.

| Column       | Type            | Constraints             | Description                                  |
|--------------|-----------------|-------------------------|----------------------------------------------|
| id           | VARCHAR(128)    | PK                      | Session ID (random, high-entropy)            |
| user_id      | BIGINT UNSIGNED | NOT NULL, FK → users.id | Owning user                                  |
| data         | TEXT            | NOT NULL                | JSON-serialized session payload              |
| ip_address   | VARCHAR(45)     | NULL                    | Client IP at session creation                |
| user_agent   | VARCHAR(512)    | NULL                    | Client User-Agent at session creation        |
| last_active  | DATETIME        | NOT NULL                | Timestamp of last request                    |
| expires_at   | DATETIME        | NOT NULL                | Absolute expiry (SESSION_MAX_AGE_DAYS)       |
| created_at   | DATETIME        | NOT NULL, DEFAULT NOW() | Session creation timestamp                   |

Index: `(user_id)`, `(expires_at)`.

---

### login_log

Audit log of all login attempts, used to enforce per-user and per-IP rate limits.

| Column      | Type            | Constraints             | Description                              |
|-------------|-----------------|-------------------------|------------------------------------------|
| id          | BIGINT UNSIGNED | PK, AUTO_INCREMENT      | Surrogate primary key                    |
| user_id     | BIGINT UNSIGNED | NULL, FK → users.id     | NULL for attempts against unknown emails |
| ip_address  | VARCHAR(45)     | NOT NULL                | Client IP                                |
| success     | TINYINT(1)      | NOT NULL                | 1 = success, 0 = failure                 |
| attempted_at| DATETIME        | NOT NULL, DEFAULT NOW() | Attempt timestamp                        |

Index: `(user_id, attempted_at)`, `(ip_address, attempted_at)`.

---

### households

A household groups users together for shared list access.

| Column      | Type            | Constraints              | Description                               |
|-------------|-----------------|--------------------------|-------------------------------------------|
| id          | BIGINT UNSIGNED | PK, AUTO_INCREMENT       | Surrogate primary key                     |
| name        | VARCHAR(128)    | NOT NULL                 | Household display name                    |
| invite_code | VARCHAR(32)     | NOT NULL, UNIQUE         | Current invite code (rotatable)           |
| currency    | CHAR(3)         | NOT NULL, DEFAULT 'EUR'  | Household-wide currency for prices (EUR, CHF, USD, GBP) |
| created_at  | DATETIME        | NOT NULL, DEFAULT NOW()  | Creation timestamp                        |

---

### household_members

Junction table linking users to households with a role.

| Column       | Type            | Constraints                     | Description                         |
|--------------|-----------------|---------------------------------|-------------------------------------|
| household_id | BIGINT UNSIGNED | NOT NULL, FK → households.id    | Owning household                    |
| user_id      | BIGINT UNSIGNED | NOT NULL, FK → users.id         | Member user                         |
| role         | ENUM('admin','member') | NOT NULL, DEFAULT 'member' | Household role               |
| joined_at    | DATETIME        | NOT NULL, DEFAULT NOW()         | Timestamp when the user joined      |

Primary key: `(household_id, user_id)`.

---

### lists

Shopping lists owned by a user within a household.

| Column       | Type                              | Constraints                  | Description                                           |
|--------------|-----------------------------------|------------------------------|-------------------------------------------------------|
| id           | BIGINT UNSIGNED                   | PK, AUTO_INCREMENT           | Surrogate primary key                                 |
| household_id | BIGINT UNSIGNED                   | NOT NULL, FK → households.id | Owning household                                      |
| owner_id     | BIGINT UNSIGNED                   | NOT NULL, FK → users.id      | User who created the list                             |
| name         | VARCHAR(128)                      | NOT NULL                     | List name                                             |
| emoji        | VARCHAR(8)                        | NULL                         | Optional emoji icon                                   |
| store        | VARCHAR(128)                      | NULL                         | Associated store name                                 |
| share_mode   | ENUM('private','household','shared') | NOT NULL, DEFAULT 'private' | Visibility scope                                    |
| created_at   | DATETIME                          | NOT NULL, DEFAULT NOW()      | Creation timestamp                                    |
| updated_at   | DATETIME                          | NOT NULL, DEFAULT NOW()      | Last modification timestamp                           |

Index: `(household_id)`, `(owner_id)`.

---

### list_members

Explicit per-user list access for `share_mode = 'shared'`.

| Column  | Type            | Constraints            | Description        |
|---------|-----------------|------------------------|--------------------|
| list_id | BIGINT UNSIGNED | NOT NULL, FK → lists.id | Target list       |
| user_id | BIGINT UNSIGNED | NOT NULL, FK → users.id | Granted user      |

Primary key: `(list_id, user_id)`.

---

### categories

Item categories (global seed data plus optional household-specific additions).

| Column       | Type            | Constraints                  | Description                                          |
|--------------|-----------------|------------------------------|------------------------------------------------------|
| id           | BIGINT UNSIGNED | PK, AUTO_INCREMENT           | Surrogate primary key                                |
| household_id | BIGINT UNSIGNED | NULL, FK → households.id     | NULL for global categories                           |
| name         | VARCHAR(64)     | NOT NULL                     | Category label                                       |
| emoji        | VARCHAR(8)      | NULL                         | Optional emoji icon                                  |
| sort_order   | INT             | NOT NULL, DEFAULT 0          | Display ordering hint                                |

Unique index: `(household_id, name)`.

---

### items

Individual line items on a shopping list.

| Column      | Type            | Constraints                   | Description                              |
|-------------|-----------------|-------------------------------|------------------------------------------|
| id          | BIGINT UNSIGNED | PK, AUTO_INCREMENT            | Surrogate primary key                    |
| list_id     | BIGINT UNSIGNED | NOT NULL, FK → lists.id       | Owning list                              |
| category_id | BIGINT UNSIGNED | NULL, FK → categories.id      | Assigned category                        |
| added_by    | BIGINT UNSIGNED | NOT NULL, FK → users.id       | User who added the item                  |
| name        | VARCHAR(128)    | NOT NULL                      | Item name                                |
| quantity    | DECIMAL(10,3)   | NOT NULL, DEFAULT 1           | Quantity                                 |
| unit        | VARCHAR(32)     | NULL                          | Unit label (kg, pcs, l, …)              |
| note        | VARCHAR(512)    | NULL                          | Free-text note                           |
| checked     | TINYINT(1)      | NOT NULL, DEFAULT 0           | Whether the item has been picked up      |
| checked_by  | BIGINT UNSIGNED | NULL, FK → users.id           | User who checked the item                |
| checked_at  | DATETIME        | NULL                          | Timestamp when checked                   |
| created_at  | DATETIME        | NOT NULL, DEFAULT NOW()       | Creation timestamp                       |
| updated_at  | DATETIME        | NOT NULL, DEFAULT NOW()       | Last modification timestamp              |

Index: `(list_id)`, `(list_id, checked)`.

---

### item_history

Immutable log of purchased (checked-off) items, used for purchase history search.

| Column       | Type            | Constraints                  | Description                                 |
|--------------|-----------------|------------------------------|---------------------------------------------|
| id           | BIGINT UNSIGNED | PK, AUTO_INCREMENT           | Surrogate primary key                       |
| household_id | BIGINT UNSIGNED | NOT NULL, FK → households.id | Owning household                            |
| user_id      | BIGINT UNSIGNED | NOT NULL, FK → users.id      | User who checked off the item               |
| item_name    | VARCHAR(128)    | NOT NULL                     | Snapshot of the item name at check-off time |
| category_id  | BIGINT UNSIGNED | NULL, FK → categories.id     | Category at check-off time                  |
| quantity     | DECIMAL(10,3)   | NOT NULL                     | Quantity at check-off time                  |
| unit         | VARCHAR(32)     | NULL                         | Unit at check-off time                      |
| purchased_at | DATETIME        | NOT NULL, DEFAULT NOW()      | Timestamp of purchase                       |

Index: `(household_id, purchased_at)`, `(household_id, item_name)` (for search).

---

### receipts

Receipt photos captured at checkout. The image bytes live on disk under
`UPLOAD_DIR/receipts/<id>.<ext>`; this table holds the OCR-parsed,
human-corrected results.

| Column      | Type         | Constraints                     | Description                                          |
|-------------|--------------|---------------------------------|------------------------------------------------------|
| id          | CHAR(36)     | PK (UUID)                       | Receipt ID — also the image filename stem            |
| household_id| CHAR(36)     | NOT NULL, FK → households.id    | Owning household (CASCADE on delete)                 |
| list_id     | CHAR(36)     | NULL, FK → lists.id             | List the receipt was attached to (SET NULL on delete)|
| uploaded_by | CHAR(36)     | NOT NULL, FK → users.id         | User who uploaded the receipt                        |
| image_ext   | VARCHAR(4)   | NOT NULL, DEFAULT 'jpg'         | Image file extension (jpg, png, webp)                |
| total       | DECIMAL(10,2)| NULL                            | Total spent, as confirmed by the user                |
| items       | JSON         | NULL                            | Array of `{ name, quantity, unit, price }`           |
| created_at  | DATETIME     | NOT NULL, DEFAULT NOW()         | Upload timestamp                                     |

---

## Relationships Summary

```
users ──< sessions
users ──< login_log
users ──< household_members >── households
users ──< lists (owner)
households ──< lists
lists ──< list_members >── users
lists ──< items
categories ──< items
households ──< categories
households ──< item_history
users ──< item_history
households ──< receipts
lists ──< receipts
users ──< receipts
```
