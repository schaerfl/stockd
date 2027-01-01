# Contract: lists, items, categories, item history, search

Area contract for the routes below. The global rules (pipeline order, security
headers, `400 Invalid JSON`, `400 Validation failed` shape, 401 before 404,
path parameters `[a-f0-9-]{36}`, production 500 body) are in
[README.md](README.md) and are not repeated here.

Tests: `tests/parity/lists.test.ts` (lists) and `tests/parity/items.test.ts`
(items, categories, history, search). Both run in `redis` and `noredis` mode;
the `Redis query cache keys` block in `items.test.ts` runs in `redis` mode only.

## 0. Conventions used below

- **"403 no household"**: the session user has no `household_members` row →
  `403 {"error":"Forbidden"}`. This check always comes first in the handler,
  before the body is read (an invalid body still gets 403).
- **"404 foreign"**: the resource does not exist *or* belongs to another
  household → `404 {"error":"Not found"}`. Unless noted, this check comes
  **before** the body is parsed, so an invalid JSON body for a foreign id is
  404, not 400.
- **Sanitised**: after validation, every string in the parsed body goes through
  `sanitise`: remove `<[^>]*>`, remove NUL, trim. Validation runs on the raw
  string, so `"<b></b>"` passes `min(1)` and is stored as `""`. Where a route
  does **not** sanitise, it says so.
- **Validation messages** are zod 4 texts, exactly:
  - missing / wrong type: `Invalid input: expected <string|number|boolean|array|int>, received <undefined|null|number|string|...>`
    (an int field given `1.5`: `Invalid input: expected int, received number`)
  - strings: `Too small: expected string to have >=N characters`, `Too big: expected string to have <=N characters`
  - numbers: `Too small: expected number to be >0` (positive), `Too small: expected number to be >=0` (min 0), `Too big: expected number to be <=99999`
  - arrays: `Too small: expected array to have >=1 items`, `Too big: expected array to have <=500 items`
  - `z.guid()`: `Invalid GUID` (any 8-4-4-4-12 hex pattern, any version; case-insensitive)
  - `details` is `fieldErrors`: one key per top-level field, in schema order,
    messages in the order zod produced them. Errors inside an array element
    (`store_ids[1]`, `categories[0].name`) are listed under the top-level
    key. A body that is not an object (`5`, `[]`, `null`, `"str"`) gives
    `{"error":"Validation failed","details":{}}`.
  - **String lengths count Unicode code points**, not UTF-16 units and not
    graphemes (zod 4.6): 8 × `🍎` passes `max(8)`, 9 fail; a 7-code-point ZWJ
    family emoji passes `max(8)`.
- Unknown body keys are dropped silently.
- **Numbers**: `DECIMAL(8,2)` columns (`quantity`, `price`) are returned as JSON
  numbers via `Number(...)`, so `"2.50"` → `2.5`, `"0.00"` → `0`. MySQL rounds
  on insert (`1.239` → `1.24`, `2.345` → `2.35`, `0.895` → `0.90`, `0.001` →
  `0.00`). Responses that echo the *request* body echo the unrounded number.
- **Timestamps** are `DATETIME` (UTC, second precision) serialised as
  `2026-12-03T10:11:12.000Z`.
- **Ids**: ids created by the handlers are `crypto.randomUUID()` (v4). Ids
  created by SQL `UUID()` (categories cloned by setup, stock rows) are
  **MySQL UUID v1** (`xxxxxxxx-xxxx-1xxx-xxxx-xxxxxxxxxxxx`, lower-case). Global
  default categories have fixed non-UUID ids (`cat-produce`, …) that do not
  match the path-parameter pattern.
- **Roles**: no route in this area checks `household_role`; members and admins
  can do everything.
- **WebSocket broadcasts** are listed per route for completeness; they are
  tested in the WS contract, not here.
- **Collation**: all text columns are `utf8mb4_unicode_ci`: comparisons,
  `UNIQUE` keys, `LIKE`, `IN` and `ORDER BY` are case- **and** accent-
  insensitive (`Äpfel` = `apfel`), and trailing spaces are ignored.

---

## 1. Lists

### GET /api/lists

- No household → `200 []`.
- Active (`is_archived = 0`) lists of the household, `ORDER BY sort_order ASC, updated_at DESC`.
- Body: array of

  ```json
  {"id":"…","name":"…","emoji":"…","store":null|"…","stores":[{"id":"…","name":"…"}],
   "total_items":3,"checked_items":1,"created_at":"…Z","updated_at":"…Z",
   "members":[{"id":"…","username":"…"}]}
  ```

  Key order as shown. `total_items` / `checked_items` are numbers (COUNT of the
  list's items / of those with `is_checked = 1`). `stores` are the linked
  stores (`list_stores` join `stores`); their order is **unspecified** (no
  ORDER BY). `members` is every member of the household (same array on every
  list); order **unspecified**. `store` is the legacy free-text column.

### GET /api/lists/archived

- No household → `200 []`.
- Archived lists of the household, `ORDER BY COALESCE(archived_at, updated_at) DESC`.
- Body: array of `{"id","name","emoji","total_items","checked_items","archived_at"}`
  where `archived_at` = `archived_at` if set, else `updated_at` (a list
  archived via `PATCH is_archived:true` has `archived_at` NULL).

### POST /api/lists

- No household → `400 {"error":"Join a household first"}` (checked before the body).
- Body schema: `name` string 1..100 (required); `emoji` string ≤8, default `🛒`;
  `store` string ≤100 (null **not** allowed); `store_ids` array of GUID. Sanitised.
- `store_ids` are filtered to stores of the household (foreign/unknown ids
  silently dropped), keeping request order. A **duplicated own store id**
  makes the second `list_stores` insert fail → `500` and the whole transaction
  (list included) is rolled back.
- Insert (one transaction): `sort_order = COALESCE(MIN(sort_order) of the household's lists (archived included), 0) - 1`,
  `share_mode = 'household'`, `created_by` = user, `store` = given or NULL.
  So every new list lands on top: -1, -2, -3, … and after a reorder to
  0..n the next one is -1.
- `201 {"id":"<uuid v4>","name":"<sanitised>","emoji":"<emoji>"}`.
- Broadcast `LIST_UPDATED {id, name}`.

### PUT /api/lists/order

- No household → 403. Body `{ids: GUID[1..500]}` (validation as above).
- For each `ids[i]`: `UPDATE lists SET sort_order = i, updated_at = updated_at WHERE id = ? AND household_id = ?`
  in one transaction. `updated_at` is explicitly preserved. Ids of other
  households, unknown ids and duplicates are ignored (no error); the index of
  a skipped id is still consumed. Lists not named keep their `sort_order`
  (so a list left out with a negative value stays above the reordered ones).
  Archived lists are updated too.
- `200 {"ok":true}`. Broadcast `LIST_UPDATED {reordered:true}`.

### PATCH /api/lists/:id

(Only PATCH and DELETE exist on `/api/lists/:id`; GET/PUT/POST → 404 route.)

- No household → 403. 404 foreign (before the body).
- Body: `name` 1..100, `emoji` ≤8, `store` ≤100 or null, `store_ids` GUID[],
  `is_archived` boolean — all optional. Sanitised.
- Updates each given column (`store: null` clears it; `is_archived` sets 0/1
  **without** touching `archived_at`; unarchiving leaves the old
  `archived_at` in place). `store_ids` (if present) is filtered like on
  create, then `list_stores` for the list is replaced (`[]` or all-foreign
  clears the links). Duplicate own ids → 500 (rolled back).
- If no column changed and `store_ids` was absent → `400 {"error":"No fields to update"}`
  (this check comes after the (empty) transaction).
- `200 {"ok":true}`. Broadcast `LIST_UPDATED {id, ...parsed body}`.

### DELETE /api/lists/:id

- No household → 403. 404 foreign. Archived lists can be deleted.
- `DELETE FROM lists` → FK cascade deletes the list's `items` and
  `list_stores`. `item_history` and `stock` are untouched.
- `200 {"ok":true}`. Broadcast `LIST_DELETED {id}`.

### POST /api/lists/:id/archive

- No household → 403. 404 foreign. The body is never read.
- `UPDATE lists SET is_archived = 1, archived_at = NOW()`; archiving an
  archived list re-stamps `archived_at`. Items are kept (still readable via
  `GET /api/lists/:id/items`, and items can still be added).
- `200 {"ok":true}`. Broadcast `LIST_UPDATED {id, archived:true}`.

### POST /api/lists/:id/clear

- No household → 403. 404 foreign. Body never read. Works on archived lists.
- `UPDATE items SET is_checked = 0, checked_by = NULL, checked_at = NULL WHERE list_id = ?`.
  **No** stock subtraction (unlike unchecking an item), no history change, no
  auto-replenish.
- `200 {"ok":true}`. Broadcasts `LIST_UPDATED {id, cleared:true}` then `ITEM_UPDATED {listId}`.

---

## 2. Items

### GET /api/lists/:id/items

- No household → 403. 404 foreign (archived lists are fine).
- Rows: items of the list `LEFT JOIN categories, users (added_by, checked_by), stores`,
  `ORDER BY c.sort_order, i.sort_order, i.created_at` (ASC; MySQL sorts the
  NULL category sort first, so **uncategorized items come first**).
- Grouped by `category_id` in order of first appearance:

  ```json
  [{"category":{"id":"<category_id>|uncategorized","name":"<c.name>|Other","emoji":"<c.emoji>|🛒"},
    "items":[{"id","name","quantity":<number>,"unit":null|"…","note":null|"…","store_id":null|"…",
              "store_name":null|"…","price":<number>,"is_checked":<bool>,"checked_at":null|"…Z",
              "checked_by":null|"<username>","added_by":null|"<username>","sort_order":<int>,"created_at":"…Z"}]}]
  ```

  Item key order as shown. `checked_by`/`added_by` are **usernames**, not ids.
  A global default category (`cat-…`) shows its English name/emoji. Two
  categories with the same `sort_order` (e.g. a household clone and its
  global source) have no defined relative order. Empty list → `[]`.

### POST /api/lists/:id/items

- No household → 403. 404 foreign (before the body).
- Body: `name` 1..200 (required); `quantity` number >0 ≤99999, default 1;
  `unit` ≤20; `category_id` string ≤36 (any string, not GUID); `note` ≤500;
  `store_id` GUID; `price` number ≥0 ≤99999, default 0. `null` is **not**
  accepted for any of them. Sanitised.
- `category_id` (if a string, `""` included) must be a category of the
  household or a global default (`household_id IS NULL`), else
  `400 {"error":"Invalid category"}`. Then `store_id` must be a store of the
  household, else `400 {"error":"Invalid store"}`. Category is checked first.
- Insert with `sort_order = COALESCE(MAX(sort_order) of the list, -1) + 1`,
  `added_by` = user, `is_checked = 0`.
- Then `INSERT INTO item_history (… name = TRIM(name), category_id, quantity, unit, store_id, price) … ON DUPLICATE KEY UPDATE name = VALUES(name)`:
  a new catalog row with `bought_count = 1`, `last_bought_at = NOW()`; if a
  row with the same name (collation-equal, e.g. `Äpfel` vs `apfel`) exists,
  only its `name` is overwritten with the new spelling — all other values stay.
- `201 {"id","list_id","name","quantity","unit","is_checked":false}` — `name`
  sanitised, `quantity` **as sent** (unrounded), `unit` **omitted entirely**
  when not sent. Key order: `id, list_id, name, quantity, [unit,] is_checked`.
- Quickwit index (no-op here), broadcast `ITEM_ADDED {…item, listId}`, query-cache invalidation.

### PATCH /api/lists/:id/items/:itemId

- No household → 403. 404 when the item does not exist, is not on *that*
  list, or the list is not the household's (before the body).
- Body: `name` 1..200; `quantity` >0 ≤99999; `unit` ≤20|null; `category_id`
  ≤36|null; `note` ≤500|null; `store_id` GUID|null; `price` ≥0 ≤99999;
  `is_checked` boolean; `sort_order` int. All optional, sanitised.
- Ownership: `Invalid category` / `Invalid store` as on POST (null skips the check and clears the column).
- Plain fields are written with one `UPDATE`. If nothing is given (and not
  `is_checked`) → `400 {"error":"No fields to update"}`.
- **`is_checked: true`** (check-off, also used by receipt auto-tick), using the
  item row **as it was before this PATCH**:
  1. `UPDATE items SET is_checked=1, checked_by=<user id>, checked_at=<now>, price=<body price ?? old price>`;
  2. history upsert by `(household, TRIM(old name))`: insert (bought_count 1) or
     update `user_id, name, quantity, unit, store_id, price` and
     `bought_count + 1`, `last_bought_at = NOW()` (category is **not** updated);
  3. stock upsert by `(household, TRIM(old name))`: `quantity += old quantity`,
     `unit = COALESCE(new, old)`, `category_id = COALESCE(new, old)`; new stock
     ids are MySQL UUID v1. The row keeps its `expires_on`, unless its quantity was 0.
  Step 1 is conditional (`… WHERE id = ? AND is_checked = 0`) and step 3 runs
  only when it changed the row, i.e. for a real unchecked → checked transition
  (fixed after the Go port, 2026-12). Checking an already checked item leaves
  `checked_by`, `checked_at` and the stock alone; the history upsert of step 2
  and the `ITEM_TOGGLED` broadcast still repeat (history count goes up again).
- **`is_checked: false`**: in one transaction, `is_checked=0, checked_by=NULL,
  checked_at=NULL` is applied with `WHERE id = ? AND is_checked = 1`; only when
  that changed the row, `subtractStock(old name, old quantity)` =
  `UPDATE stock SET quantity = GREATEST(0, quantity - ?)` follows, with g/kg and
  ml/L converted to the unit of the stock since 0.5.0 (fixed after
  the Go port, 2026-12: it used to subtract even if the item was not checked);
  `expires_on` is cleared when that leaves nothing;
  the other fields of the body are written in the same transaction. Then
  auto-replenish (always, also when nothing changed) for the old name (errors swallowed): if the stock row
  has `auto_replenish = 1`, `min_quantity` set, `quantity <= min_quantity`, the
  household's `replenish_list_id` is a non-archived own list, and that list has
  no unchecked item with the same name (case-insensitive), insert an item
  there: `quantity = max(1, ceil((target_quantity ?? min_quantity) - quantity))`,
  stock's unit and category, `price 0`, `sort_order 0` (column default),
  `added_by` = acting user; plus a history upsert (`name` only on duplicate).
  Order matters: the row is unchecked **before** the replenish check, so when
  the replenish list is the item's own list the (now unchecked) item counts as
  "already listed" and no second row is added (pinned).
  History is otherwise not touched by unchecking.
- `200 {"ok":true}`. Broadcasts: check → `ITEM_TOGGLED {itemId,listId,is_checked:true,checked_by:<username>}`;
  uncheck → `ITEM_TOGGLED {…is_checked:false…}`; other updates → `ITEM_UPDATED {itemId,listId}`.
  Query-cache invalidation.

### PUT /api/lists/:id/items/order

- No household → 403. 404 foreign list (before the body). Body `{ids: GUID[1..500]}`.
- In one transaction, for each `ids[i]`: `UPDATE items SET sort_order = i WHERE id = ? AND list_id = <this list>`.
  Ids not on this list (other lists, other households, unknown) are ignored;
  their index is still consumed (gaps). Items not named keep their value.
- `200 {"ok":true}`. Broadcast `ITEM_UPDATED {listId}`. Query-cache invalidation.

### DELETE /api/lists/:id/items/:itemId

- No household → 403. Unknown ids, an item of another household and an item on
  another list → `404 {"error":"Not found"}` (same message as the item PATCH),
  no history row, no broadcast, no cache invalidation (fixed after the Go port,
  2026-12; they used to answer `200 {"ok":true}` and announce the delete).
- If the item exists on that list in the household: history upsert from the
  item (`name = TRIM(name)`, category, quantity, unit, store, `price || 0`;
  on duplicate only `name`) — so a renamed item gets its own catalog row —
  then the item is deleted.
- `200 {"ok":true}`. Broadcast `ITEM_DELETED {itemId, listId}`. Query-cache invalidation.

---

## 3. Categories

### GET /api/categories/defaults

- No household check at all. `200`, `Response.json` of the global set
  (`household_id IS NULL ORDER BY sort_order`), **English names only**
  (localisation happens in the client, which sends translated names to setup):

  | id | name | emoji | sort_order |
  |---|---|---|---|
  | cat-produce | Produce | 🥦 | 1 |
  | cat-dairy | Dairy & Eggs | 🧈 | 2 |
  | cat-meat | Meat & Fish | 🍖 | 3 |
  | cat-bakery | Bakery | 🥐 | 4 |
  | cat-frozen | Frozen | 🧊 | 5 |
  | cat-beverages | Beverages | 🧃 | 6 |
  | cat-snacks | Snacks | 🍪 | 7 |
  | cat-personal-care | Personal Care | 🧴 | 8 |
  | cat-cleaning | Cleaning | 🧹 | 9 |
  | cat-other | Other | 🛒 | 99 |

### GET /api/categories

- No household → `200 []` with `content-type: application/json;charset=utf-8`.
- Otherwise `[{"id","name","emoji","sort_order"}]` of the household
  (`ORDER BY sort_order`; ties unspecified), with
  **`content-type: application/json`** (no charset) — in both Redis modes.
  A new household has **no** categories (none are cloned on creation).
- **Query cache** (Redis only). Bun and Go pods share Redis during a rolling
  deploy, so keys and values must be byte-compatible:
  - key `cache:<household_id>:categories` (the household UUID as stored);
    sibling key `cache:<household_id>:stores` (stores contract) shares the prefix.
  - value = the exact response body bytes, `JSON.stringify` of
    `[{"id","name","emoji","sort_order"}]` (key order as shown, no spaces,
    non-ASCII written raw as UTF-8, `"` escaped as `\"`).
  - written with `SET key value EX 60` (`QUERY_CACHE_TTL = 60`) on a miss only.
    A hit is a plain `GET`: the TTL is not refreshed and the stored string is
    sent back verbatim (whatever pod wrote it), with `content-type: application/json`.
  - no household → nothing is read or written.
  - invalidation = `SCAN 0 MATCH cache:<household_id>:* COUNT 100` loop + `DEL`
    of every key found: drops categories, stores and any other key under that
    household's prefix, never another household's keys.
  - **Invalidating routes** (each pinned by a test; the invalidation runs only
    after the write succeeded): `POST /api/categories`, `PATCH /api/categories/:id`,
    `POST /api/categories/setup`, `POST /api/lists/:id/items`,
    `PATCH /api/lists/:id/items/:itemId` (incl. check/uncheck),
    `PUT /api/lists/:id/items/order`, `DELETE /api/lists/:id/items/:itemId`
    (when the item existed), `POST /api/items/history`,
    `PATCH /api/items/history/:id`, `DELETE /api/items/history/:id`.
  - **Not invalidating** (each pinned by a step): the list routes of §1 —
    `POST /api/lists`, `PATCH /api/lists/:id`, `PUT /api/lists/order`,
    `POST /api/lists/:id/archive`, `DELETE /api/lists/:id`, `POST /api/lists/:id/clear`;
    reads (`GET /api/lists/:id/items`; no GET handler invalidates); and failed
    writes (`400` validation on `POST /api/categories`, `400 No fields to update`
    on an item PATCH, `404` on a DELETE of an unknown item). A change made that way stays invisible to
    `GET /api/categories` for up to 60 s.
  - Without Redis every read hits MySQL (no stale window).

### POST /api/categories

- No household → 403. Body: `name` 1..50, `emoji` 1..8 (both required). Sanitised.
- `sort_order = (MAX(sort_order) of the household ?? 99) + 1` → first is 100.
  Duplicate names are allowed.
- `201 {"id":"<uuid v4>","name","emoji","sort_order"}`. Invalidation, broadcast `CATEGORIES_UPDATED {}`.

### PATCH /api/categories/:id

(Only PATCH exists. Global ids like `cat-produce` do not match the path pattern → route 404.)

- No household → 403. 404 for unknown / other household's / global categories (before the body).
- Body: `name` 1..50, `emoji` 1..8, optional, sanitised. Neither → `400 {"error":"No fields to update"}`.
- `200 {"ok":true}`. Invalidation, broadcast `CATEGORIES_UPDATED {}`.

### POST /api/categories/setup

- No household → 403. Body: `categories`: array (0..50) of `{id: string ≤36, name: string ≤100}` (both required, empty strings allowed).
  **Not sanitised** (names stored verbatim, markup included).
- For each entry, in order, one statement (no transaction):
  `INSERT INTO categories (id, household_id, name, emoji, sort_order) SELECT UUID(), <hh>, <name>, emoji, sort_order FROM categories WHERE household_id IS NULL AND id = <id> AND NOT EXISTS (same household, same name)`.
  So: unknown or non-global ids insert nothing; a name that already exists
  in the household (collation-equal) is skipped; the same global id twice
  with two names gives two categories with the same `sort_order`; ids are
  MySQL UUID v1.
- A name of 51..100 code points passes validation but exceeds `VARCHAR(50)`
  (strict SQL mode) → `500`; entries before it stay inserted, entries after it are not.
- `201 {"ok":true}` (also for `[]`). Invalidation, broadcast `CATEGORIES_UPDATED {}`.

---

## 4. Item history (catalog)

`item_history` has `UNIQUE (household_id, name)` under the collation, so
`Milch`/`MILCH`/`milch ` and `Äpfel`/`apfel` are the same row.

### GET /api/households/me/history

- No household → `200 []`.
- Optional `q`: `AND ih.name LIKE '%<q>%'` — `%` and `_` in `q` are **not**
  escaped (`q=_` matches everything); case- and accent-insensitive. Empty `q` = no filter.
- `ORDER BY bought_count DESC, last_bought_at DESC LIMIT 20`.
- `[{"id","name","category_id","category_name","category_emoji","quantity":<number>,"unit","bought_count":<int>,"last_bought_at":"…Z"}]`
  (category from a LEFT JOIN; no description, store or price).

### POST /api/items/history

- No household → 403. Body: `name` 1..200 (required), `description` ≤500,
  `category_id` ≤36, `quantity` >0 ≤99999 (default 1), `unit` ≤20, `store_id`
  GUID, `price` ≥0 ≤99999 (default 0); null not accepted. Sanitised.
- `category_id` (a string, `""` included) must be a category of the household
  or a global default, else `400 {"error":"Invalid category"}`, nothing stored
  (fixed after the Go port, 2026-12; a foreign category used to be accepted and
  an unknown one was a 500 from the FK). **No store ownership check**: a store
  of another household is accepted and stored; `store_id` has no FK: any GUID
  is stored.
- `INSERT … ON DUPLICATE KEY UPDATE name, description, category_id, quantity, unit, store_id, price = VALUES(…)`
  (omitted optional fields reset to NULL / 1 / 0; `bought_count`,
  `last_bought_at`, `user_id` and the row id are kept).
- `201 {"id":"<new uuid v4>","name":"<sanitised>","category_id":<given>|null}`.
  On a duplicate the returned `id` is a fresh UUID that matches **no** row.
- Invalidation.

### PATCH /api/items/history/:id

- No household → 403. 404 unknown/foreign (before the body).
- Body: `name` 1..200, `description` ≤500|null, `category_id` ≤36|null,
  `quantity` **≥0** (0 allowed here) ≤99999, `unit` ≤20|null, `store_id`
  GUID|null, `price` ≥0 ≤99999. Optional, sanitised (`name` also trimmed). No
  store ownership check. A string `category_id` must be a category of the
  household or a global default, else `400 {"error":"Invalid category"}` (checked
  before anything is written; fixed after the Go port, 2026-12). Nothing given
  → `400 {"error":"No fields to update"}`.
- Renaming onto another existing name (collation-equal) violates the unique
  key → `500`.
- `200 {"ok":true}`. Invalidation.

### DELETE /api/items/history/:id

- No household → 403. 404 unknown/foreign.
- One transaction, all matched by `(household, name = <TRIM(entry name)>)` under the collation:
  delete items on the household's **non-archived** lists (archived lists are
  kept as a record), delete the `stock` row, delete the history row(s).
- `200 {"ok":true,"removed_from_lists":<deleted items>,"removed_from_stock":<0|1>}`.
- Invalidation; broadcast `ITEM_DELETED {listId}` per affected list and `STOCK_UPDATED {}` if a stock row was removed.

---

## 5. Search: GET /api/search/items

- No household → `200 []`. Parameters: `q` (trimmed), `category_id` (optional).
  Never cached (bypasses the query cache on purpose).
- **Hydrate** (MySQL), producing entries

  ```json
  {"history_id":null|"…","name","description":null|"…","category_id","category_name","category_emoji",
   "quantity":<number>,"unit":null|"…","store_id":null|"…","price":<number>,
   "lists":[{"item_id","list_id","list_name","list_emoji","is_checked":<bool>,"quantity":<number>,"unit"}]}
  ```

  1. Items on the household's **non-archived** lists (`[AND category_id = ?]`),
     `ORDER BY i.name, i.created_at DESC LIMIT <itemsLimit>`, grouped by
     `name.toLowerCase().trim()` (JS: full Unicode lower-casing, Unicode
     whitespace trim; **not** the collation) in that order, so `Äpfel` and
     `apfel` are two groups even though MySQL treats them as one name. A group
     takes `name` and category from its first row; `lists` holds every row of
     the group in row order.
  2. History rows are fetched with SQL `LOWER(TRIM(name)) IN (<group keys>)`
     (collation match, so one row can match several keys), then each row is
     assigned **only** to the group whose key equals `history.name.toLowerCase().trim()`
     exactly (JS string equality); other groups keep `history_id: null`,
     `description: null`, `quantity: 1`, `unit: null`, `store_id: null`, `price: 0`.
     A matched group gets `history_id`, `description`, `quantity` (`Number || 1`,
     so 0 → 1), `unit`, `store_id`, `price` (`Number || 0`). The category stays
     the item's. Pinned: items `Äpfel` (older) and `apfel` with the single
     history row `apfel` → `q=apfel` gives `apfel` (history filled) then
     `Äpfel` (history_id null, quantity 1).
  3. History rows whose name is not one of the keys (`NOT IN`, collation
     rules) `[AND category_id = ?]`, `ORDER BY bought_count DESC LIMIT <historyLimit>`
     (ties unspecified), appended as entries with `lists: []`. Items on
     archived lists therefore only show up through their history row.
- **Empty `q`** (absent, `""` or whitespace): the hydrated array with limits
  200 items / 50 history rows, returned as is (not sliced, not scored).
- **Non-empty `q`**: Quickwit candidate names (see §6; always `null` here) →
  hydrate with limits 2000/2000 → score every entry:
  `score = max(fuzzyScore(q, name), description ? 0.6 × fuzzyScore(q, description) : 0)`,
  drop `score <= 0`, sort by score DESC, ties by hydrate position, return the first 50.
- **fuzzyScore(q, t)** (`src/shared/fuzzy.ts`): normalise both with
  `toLowerCase().trim().normalize('NFD')` and remove U+0300–U+036F (so
  `Ä`→`a`, `é`→`e`; `ß` stays). Then: `q` empty → 1.0; `t` empty → 0;
  equal → 1.0; `t` starts with `q` → 0.9; a word of `t` (split on
  `[\s-]+`) starts with `q` → 0.8; `t` contains `q` → 0.7; `q` is a subsequence
  of `t` → `min(0.6, 0.4 + 0.2 × len(q)/len(t))`; else 0. `kaese` does **not**
  match `Käse`.
  - **Whitespace**: `trim()` (here, for `q` in the handler, and for group keys)
    and `\s` in the word split are the ECMAScript sets: TAB, LF, VT, FF, CR,
    SPACE, U+00A0 (NBSP), U+1680, U+2000–U+200A, U+2028, U+2029, U+202F,
    U+205F, U+3000, U+FEFF. **Not** U+0085 (NEL) — note Go's `unicode.IsSpace`
    includes U+0085 and excludes U+FEFF, and Go's regexp `\s` is ASCII only.
    Pinned: `Soja<NBSP>Milch` is a word-prefix (0.8) match for `milch`, and
    `<NBSP>milch<U+2003>` / `<U+FEFF>milch` rank like `milch`.
  - **Units**: `len(q)`/`len(t)` are UTF-16 code units of the normalised
    strings. The subsequence loop iterates `t` by **code point**
    (`for (const ch of t)`) but compares with `q[i]`, a single UTF-16 unit, so
    a non-BMP character (emoji) in `q` can never be matched in the
    subsequence step (exact/prefix/word/substring still work), and non-BMP
    characters in `t` are simply skipped.
  - Tier order pinned on a second fixture where score order is the reverse of
    name order: `milch` → Milch (1.0), Milchreis (0.9), Bio Milch, Frische
    Milch, Soja<NBSP>Milch (0.8, catalog order), Ahornmilch (0.7), Ziegenkäse
    (history-only, description `milch` → 0.6), Quark (description `Frische
    Milch, mager` → 0.8 × 0.6 = 0.48), Mineralwasser leicht (subsequence 0.45);
    `ahorn` → Ahorn (history-only, exact 1.0, later in the catalog) before
    Ahornmilch (list item, prefix 0.9).
- Example fixture (pinned in the tests): list items Äpfel, Apfelsaft, Milch
  (two lists), Hafermilch, Vollmilch, Käse, Mehl; archived-list item Zucker
  (bought 2×); history-only Tomaten (description "Dose, passiert"). Results:
  `apfel`/`ÄPFEL` → Äpfel, Apfelsaft; `MILCH`/`  milch  ` → Milch, Hafermilch,
  Vollmilch; `el` → Äpfel, Apfelsaft, Mehl, Hafermilch; `mlch` → Milch,
  Vollmilch, Hafermilch; `kase`/`KÄSE` → Käse; `kaese` → []; `zuker` →
  Zucker; `passiert`/`dose` → Tomaten; empty → Äpfel, Apfelsaft, Hafermilch,
  Käse, Mehl, Milch, Vollmilch, Zucker, Tomaten.

## 6. Quickwit path (checked by reading `src/api/lib/quickwit.ts`, not tested)

The suite runs with `QUICKWIT_URL` empty, so every helper is a no-op. With it set:

- Base URL = `QUICKWIT_URL` without trailing slashes; never used in demo mode.
  Every request has a 1500 ms timeout; any failure (network, timeout, non-2xx)
  is logged once per process and degrades to the SQL path.
- Startup `initQuickwit`: `GET /api/v1/indexes/stockd_items`; on 404 create it
  with `POST /api/v1/indexes` (version 0.8, fields `doc_id` raw+fast,
  `household_id` raw, `name` default tokenizer with positions, `description`,
  `category_name`; default search fields name/description/category_name;
  commit timeout 5 s).
- Search: split `q` on whitespace, lower-case each term, strip
  `+ - & | ! ( ) { } [ ] ^ " ~ * ? : \ /`, drop empty terms, append `*`. No
  terms → `null`. Query `household_id:"<hh>" AND (t1* OR t2* …)`,
  `GET /api/v1/stockd_items/search?query=<urlencoded>&max_hits=200`. Result:
  distinct `hits[].name` in hit order. `null` or `[]` → hydrate without a
  name filter (same as no Quickwit); a non-empty list → both hydrate queries
  add `AND LOWER(TRIM(name)) IN (<lower-cased trimmed candidates>)`. Ranking
  is always the fuzzy score above, so results equal the SQL path whenever
  the candidates cover every match.
- Indexing (fire-and-forget, never awaited by the response):
  `POST /api/v1/stockd_items/ingest?commit=auto`, NDJSON
  `{doc_id:"<hh>:<lower(trim(name))>", household_id, name: trim(name), description, category_name:""}`
  after item add, check-off, history create (with description) and history
  update (new or old name/description). There is no delete path.

## 7. Database writes made by the tests (API cannot do these)

All on the test's own rows, only to make second-precision timestamps
deterministic or to observe the cache:

- `lists.updated_at` (tie-break of `GET /api/lists`; proving reorder keeps `updated_at`).
- `lists.archived_at` / `lists.updated_at` (order of `GET /api/lists/archived`).
- `items.created_at` (tie-break in `GET /api/lists/:id/items`; order inside a search group and of the catalog).
- `item_history.last_bought_at` (tie-break of `GET /households/me/history`).
- `categories.name` (simulates a change that bypasses invalidation, to observe the Redis query cache).
- Redis (redis mode only, raw `Bun.RedisClient` on `REDIS_URL`): `SET`/`EXPIRE`
  of `cache:<own household>:categories` (a value "written by another pod") and
  of `cache:<own household>:other` (proves the prefix-wide delete).

## 8. Quirks (asserted as-is)

1. `POST /api/lists` without household is `400 Join a household first`, every other write is `403 Forbidden`.
2. Markup-only strings (`<b></b>`) pass `min(1)` and are stored empty (validate before sanitise).
3. (fixed after the Go port, 2026-12) `DELETE /api/lists/:id/items/:itemId` of a foreign/unknown item is `404 {"error":"Not found"}` without side effects.
4. `POST /api/lists/:id/items` echoes the unrounded request `quantity` and omits `unit` when not sent.
5. A quantity like `0.001` passes `>0` and is stored as `0.00`.
6. (fixed after the Go port, 2026-12) Stock moves only on a real state transition (check adds once, uncheck subtracts once, double check / double uncheck / uncheck of a never-checked item change nothing). Still true: checking twice bumps the history `bought_count` twice, and check/uncheck combined with other fields use the pre-update name and quantity for history/stock.
7. `clear` unchecks without touching stock (unlike unchecking one item).
8. `PATCH /api/lists/:id {is_archived:true}` leaves `archived_at` NULL; unarchiving keeps a stale `archived_at`.
9. Duplicate store ids in `store_ids` → 500.
10. `GET /api/categories` with a household is `application/json` without charset; without a household it has the charset.
11. Category setup does not sanitise, accepts empty names, and fails with 500 halfway for names of 51–100 characters.
12. Categories cloned by setup (and stock rows) have MySQL UUID v1 ids.
13. `POST /api/items/history` returns a fresh id that does not match the row on a duplicate name, resets omitted fields, and does no ownership check on the store. (Fixed after the Go port, 2026-12: a foreign or unknown `category_id` is `400 {"error":"Invalid category"}` on POST and PATCH of history entries; own and global categories are accepted.)
14. History rename onto an existing name → 500. History quantity may be 0 (but search reports it as 1).
15. History `q` does not escape `%`/`_`.
16. History and stock names are matched under `utf8mb4_unicode_ci`: adding `apfel` after `Äpfel` renames the single catalog row; deleting `Milch` from the catalog removes `milch` items too.
17. Validation lengths count code points.
18. Reordering a list keeps `updated_at`; ids are applied by array index, gaps included; archived lists are reordered too.
19. Search groups by JS `toLowerCase().trim()` while MySQL compares by collation: two spellings like `Äpfel`/`apfel` are two entries, only one of which gets the (single) history row.
