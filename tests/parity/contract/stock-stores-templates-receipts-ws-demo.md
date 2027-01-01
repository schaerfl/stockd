# Contract: stock, stores, templates, receipts, WebSocket, demo mode

Observed behavior of the Bun backend (`src/api`), written so the Go server can
be implemented from this file plus the tests. Global rules (pipeline order,
security headers, cookie, error bodies, body cap, timeout) are in
[README.md](README.md); this file only adds what is specific to these areas.

Tests: `tests/parity/stock-stores.test.ts`, `templates-receipts.test.ts`,
`ws.test.ts`, `demo.test.ts`.

Conventions used below:

- "JSON" = `application/json;charset=utf-8` plus the security headers, unless
  stated otherwise.
- "household member" = a session whose user has a household. All routes in
  this file need a session (`401 {"error":"Unauthorized"}` otherwise, before
  routing). `user.household_id` comes from the session, so a user without a
  household reaches each handler with `household_id = null`.
- "Another household's id" behaves exactly like an unknown id unless noted.
- Path ids match `[a-f0-9-]{36}` only; anything else is the router's
  `404 {"error":"Not found"}` (global contract).
- Timestamps (`updated_at`, `created_at`) are the MySQL `DATETIME` read in UTC
  and serialised as `YYYY-MM-DDTHH:mm:ss.000Z`.
- Numbers from `DECIMAL` columns are returned as JSON **numbers** (not
  strings). Writes are rounded to 2 decimals by the table (`DECIMAL(8,2)` /
  `(10,2)`), but a response that echoes the request value echoes it unrounded.
- Collation is `utf8mb4_unicode_ci`: name comparisons and unique keys are case-
  and accent-insensitive (`Crème` = `creme`), and `ORDER BY name` sorts that way.
- "Body" parsing styles (important, they differ per handler):
  - **zod style** (`parseBody`): invalid JSON → `400 {"error":"Invalid JSON"}`;
    schema failure → `400 {"error":"Validation failed","details":{...}}`.
    A non-object body (`null`, `[]`, `"text"`, `7`) fails the schema with
    `details: {}`. Used by `POST /api/stores`.
  - **lenient style** (every stock and template handler; `create-list` has its
    own rule, see there): the body is read like the zod style, except that a
    non-object that is not `null` (`[]`, `"text"`, `7`) is handled as `{}`, an
    object with no fields. Invalid or empty JSON → `400 {"error":"Invalid JSON"}`;
    a JSON **`null`** body → `400 {"error":"Validation failed","details":{}}`
    (fixed after the Go port, 2026-12; the Bun handlers took invalid/empty JSON
    as `{}` and answered `null` with `500 {"error":"Internal server error"}`).
  - **sanitised**: `sanitiseStrings` is applied to the parsed body: every string
    (recursively, including array items and object values, not keys) has
    `<…>` tag sequences removed (`/<[^>]*>/g`), NUL removed and is trimmed.

---

## 1. Stock

Table `stock(id, household_id, name VARCHAR(200), quantity DECIMAL(8,2),
target_quantity DECIMAL(8,2) NULL, min_quantity DECIMAL(8,2) NULL,
auto_replenish TINYINT(1) default 0, expires_on DATE NULL, unit VARCHAR(20) NULL, category_id NULL
FK categories ON DELETE SET NULL, updated_at ON UPDATE CURRENT_TIMESTAMP)`,
unique `(household_id, name)`.

### GET /api/stock

- No household → `200 []`.
- Else `200` array ordered by `categories.sort_order` (rows without a category
  first), then `name`. Row:

  ```json
  {"id":"<uuid>","name":"Milk","quantity":2.5,"target_quantity":6,"min_quantity":null,
   "auto_replenish":true,"expires_on":"2027-01-05|null","unit":"l","category_id":"<uuid>|null",
   "category_name":"…|null","category_emoji":"…|null","updated_at":"<iso>"}
  ```

  `quantity` is always a number, `target_quantity`/`min_quantity` number or
  `null`, `auto_replenish` boolean, `expires_on` a plain day `YYYY-MM-DD` or `null`.
  Category data comes from a LEFT JOIN on the
  category id **without** a household filter (see quirk Q-S3).

### POST /api/stock  (lenient + sanitised)

1. No household → `400 {"error":"Join a household first"}`.
1b. The body is read first (see "lenient style"): invalid/empty JSON → `400
   Invalid JSON`, `null` → `400 Validation failed` (fixed after the Go port, 2026-12).
2. After sanitising, `name` must be a non-empty string, else `400
   {"error":"Name is required"}` (covers missing, wrong type, empty,
   whitespace, tag-only and the non-object bodies `[]`, `"text"`, `7`).
3. `quantity = min(max(0, Number(body.quantity) || 1), 999999.99)`:
   missing/`null`/`0`/`""`/`NaN` text → 1; negative → 0; numeric text is parsed
   (`"2.5"` → 2.5); `true` → 1; a value above the `DECIMAL(8,2)` column maximum,
   `Infinity` included, clamps to `999999.99` (Q-S8).
4. `unit = body.unit || null` (`""` → null). `category_id = body.category_id || null`.
   The unit is not validated (longer than 20 chars fails in the database → 500,
   see Q-S2). A truthy `category_id` must be a string naming a category of the
   household or a global default, else `400 {"error":"Invalid category"}` and
   nothing is written (fixed after the Go port, 2026-12; same rule and message
   as list items).
   `expires_on` (since 0.3.0): falsy → NULL, otherwise it must be a string naming
   a real calendar day as `YYYY-MM-DD`, year 1000 or later, else
   `400 {"error":"Invalid date"}` and nothing is written.
5. `INSERT … ON DUPLICATE KEY UPDATE quantity = LEAST(quantity + VALUES(quantity), 999999.99),
   unit = COALESCE(VALUES(unit), unit), category_id = COALESCE(VALUES(category_id), category_id)`
   keyed on `(household_id, name)`. An existing row (case/accent-insensitive
   name) therefore has the quantity added, the sum capped at the column maximum
   `999999.99` (Q-S8); unit and category are replaced only when the request
   supplies one; the stored name is never changed. Since 0.5.0 an amount in g
   for a row in kg, or the other way round, and the same for ml and L, is
   converted to the unit of the row, which then stays. The earlier of two expiry
   dates wins; a row whose quantity was 0 takes the date of the request.
6. Broadcast `STOCK_UPDATED {}`; `201 {"id":"<uuid>","name":"<trimmed>","quantity":<computed number>}`.
   When the upsert merged into an existing row the answer is that row, post-merge:
   its real id, its stored name and its new total quantity (fixed after the Go
   port, 2026-12; it used to return a fresh uuid matching no row, Q-S1). The
   upsert and the read of the row run in one transaction.

### PATCH /api/stock/:id  (lenient)

Order of checks:

1. No household → `403 {"error":"Forbidden"}`.
2. Row not found in this household → `404 {"error":"Not found"}` (before the body is read).
3. Body processed in this order; the first failure returns and nothing is written:
   - `quantity` present (`!== undefined`): `Number(q)` must be finite else
     `400 {"error":"Invalid number"}`; value `min(max(0, Number(q)), 999999.99)`
     (Q-S8). `null` and `""` are 0 (Q-S4).
   - `target_quantity` / `min_quantity` present: `null` → NULL; otherwise must be
     finite (`400 "Invalid number"`); value `min(max(0, Number(v)), 999999.99)` (Q-S8).
   - `auto_replenish` present: truthiness → 1/0 (`"false"` is truthy, `0`, `""`,
     `null`, `false` are off).
   - `unit` present: stored as given (`null` clears; no validation).
   - `category_id` present: `null` clears; anything else must be a string naming a
     category of the household or a global default, else `400
     {"error":"Invalid category"}` (nothing written; fixed after the Go port,
     2026-12).
   - `expires_on` present: `null` clears; anything else must be a day as in POST,
     else `400 {"error":"Invalid date"}` (nothing written). When `quantity` is
     sent without it and ends up 0, the date is cleared.
   - `name` and all other keys are ignored.
4. No updatable key → `400 {"error":"No fields to update"}` (also for `[]`; invalid JSON is rejected earlier).
5. `UPDATE stock SET … WHERE id = ?`.
6. If `quantity` was in the body: run the auto-replenish rule (below) with the
   row's stored name; any error in it is swallowed.
7. Broadcast `STOCK_UPDATED {}`; `200 {"ok":true}`.

Invalid/empty JSON → `400 Invalid JSON` and a JSON `null` body → `400 Validation
failed` (both after the 404 check; fixed after the Go port, 2026-12).

### DELETE /api/stock/:id

No household → `403 Forbidden`. Otherwise `DELETE … WHERE id = ? AND household_id = ?`,
broadcast `STOCK_UPDATED {}`, `200 {"ok":true}` **whether or not a row existed**
(unknown or foreign ids: nothing deleted, still announced; Q-S5).

### Auto-replenish rule (`replenishIfLow`)

Runs after a stock `PATCH` that contained `quantity`. (The same function runs
after a list item is **unchecked**; see lists-items contract.) Inputs: the
stock row of that name, `households.replenish_list_id` (set through
`PATCH /api/households/me`; only a non-archived list of the household is
accepted there; deleting the list sets it to NULL).

An item is added only when all hold, evaluated in this order (each failure is
silent):

1. `auto_replenish = 1`.
2. `min_quantity` is not NULL.
3. `quantity <= min_quantity` (at the minimum counts; above does not).
4. The household has a replenish list that exists, belongs to it and is **not
   archived** (checked at this moment).
5. No **unchecked** item with the same name (`LOWER(name) = LOWER(?)`) is on that
   list. A checked item does not block.

Then: `full = target_quantity ?? min_quantity`; `qty = max(1, ceil(full - quantity))`.
Inserts into `items` (new uuid, list, `category_id` and `unit` of the stock
row, `added_by` = the acting user, `name` = stock name trimmed, `quantity = qty`,
`price = 0`, other columns default: `sort_order 0`, unchecked) and upserts
`item_history` for `(household, name)` with `ON DUPLICATE KEY UPDATE name = VALUES(name)`
(first insert: `bought_count 1`, quantity `qty`, unit, price 0, category).
Broadcast `ITEM_ADDED` with payload
`{"id":<item id>,"list_id":<list id>,"name":<name>,"quantity":<qty>,"unit":<unit|null>,"is_checked":false}`
(**no** `listId` key; unit is `null` when the stock row has none). The query
cache is not invalidated here.

Changing only min/target/switch never triggers it; it needs a `quantity` update.

### Stock side effects of list items (covered by stock-stores tests)

- Checking an item off: `INSERT … ON DUPLICATE KEY` into stock for `(household,
  item name trimmed)` adding the **item's** quantity, the resulting stock total
  capped at `999999.99` (`LEAST(quantity + VALUES(quantity), 999999.99)`, Q-S8),
  unit/category via COALESCE, g/kg and ml/L converted as in `POST /api/stock`
  (since 0.5.0). No `STOCK_UPDATED` is broadcast for it.
- Unchecking: `quantity = GREATEST(0, quantity - item.quantity)`, converted the
  same way, for the stock row of that name (name match is exact-ci via the collation), then the
  replenish rule.
- Stock follows real state transitions only (fixed after the Go port, 2026-12):
  checking adds only when the item really moved from unchecked to checked,
  unchecking subtracts only when it moved from checked to unchecked. Checking a
  checked item or unchecking an unchecked one changes no stock (history count,
  broadcast and the replenish rule after an uncheck are unchanged). The decision
  is a conditional `UPDATE … AND is_checked = 0|1` with rows-affected, so
  concurrent requests move the stock once per transition.
- `DELETE /api/items/history/:id`: also removes the stock row of that name
  (response `removed_from_stock`), broadcasting `STOCK_UPDATED` when one was removed.

### Quirks (stock)

- **Q-S1** (fixed after the Go port, 2026-12) `POST /api/stock` merging into an existing row returns that row's real id, stored name and post-merge quantity.
- **Q-S2** Unvalidated `unit` and length overflow surface as 500 from MySQL. (A `category_id` that does not exist is now a 400 `Invalid category`, see Q-S3.)
- **Q-S3** (fixed after the Go port, 2026-12) A category id of **another household** or a non-existent one is `400 {"error":"Invalid category"}` on POST and PATCH; global default categories are accepted, as for items.
- **Q-S4** `PATCH` with `quantity: null` or `""` sets 0 (`Number(null) = 0`); `POST` treats the same as 1.
- **Q-S5** `DELETE` of an unknown/foreign id is 200 and announced.
- **Q-S6** (fixed after the Go port, 2026-12) Invalid JSON is `400 Invalid JSON` and a JSON `null` body `400 Validation failed` on POST and PATCH (was `Name is required` / `No fields to update` and a 500).
- **Q-S7** `auto_replenish: "false"` turns it on.
- **Q-S8** (fixed after the Go port, 2026-12) `quantity`, `target_quantity` and
  `min_quantity` are clamped to the `DECIMAL(8,2)` column maximum `999999.99`
  before being written: a larger finite number is stored as `999999.99` instead
  of overflowing the column (MySQL error 1264 → 500), and on POST `Infinity`
  (e.g. from `"1e999"`) clamps to `999999.99` rather than reaching the JSON
  encoder as `+Inf` (which used to panic → 500). PATCH still rejects a
  non-finite number with `400 Invalid number` before the clamp. The additive
  upserts (POST merging into an existing row, and checking a list item off into
  stock) likewise cap the accumulated total with
  `LEAST(quantity + VALUES(quantity), 999999.99)`, so repeated adds can no longer
  push a row past the column maximum.

---

## 2. Stores

Table `stores(id, household_id, name VARCHAR(100), category_order JSON NULL, created_at)`, unique
`(household_id, name)` (ci). `list_stores` rows cascade with the store;
`items.store_id` has **no** foreign key (index only).

### GET /api/stores

- No household → `200 []` (JSON with charset).
- Else `200` array `[{"id","name","category_order","created_at"}]` ordered by `name`.
  `category_order` (since 0.4.0) is an array of category ids or `null`.
  **Content-Type is `application/json` without charset** (plus the security
  headers), with and without Redis (Q-ST1). With Redis the body is cached per
  household as the exact response body string for 60 s (Redis key
  `cache:<household id>:stores`, `SETEX`, TTL ≤ 60). A cache hit is served as
  stored, so a change made to the row behind the API (SQL, another pod without
  the invalidation) is **stale for up to 60 s**. The key is dropped, together with
  every other `cache:<household id>:*` key (e.g. `…:categories`, same prefix
  `SCAN`/`DEL`), by: a store created (201), any store delete, a category order set, and a receipt that
  ticked at least one item (`receipts.ts:109`); a duplicate-name POST (200) and a
  receipt that ticked nothing leave it. Other households' keys are never touched.
  Without Redis every read queries the database (always fresh).
  (Test note: staleness is shown by updating `stores.name` of the test's own
  row with SQL, a write the API cannot do; the README allows it only with this note.)

### POST /api/stores  (zod style, then sanitised)

1. No household → `400 {"error":"Join a household first"}`.
2. Schema `{ name: string, 1..100 chars }`; unknown keys dropped. Messages (zod v4):
   - missing → `details {"name":["Invalid input: expected string, received undefined"]}`
   - wrong type → `["Invalid input: expected string, received number"]` (`…received null`, etc.)
   - `""` → `["Too small: expected string to have >=1 characters"]`
   - 101 chars → `["Too big: expected string to have <=100 characters"]`
   - non-object body → `{"error":"Validation failed","details":{}}`
   - invalid JSON / empty body → `400 {"error":"Invalid JSON"}`
   Length is checked **before** sanitising.
3. `name` is sanitised (tags stripped, trimmed). **Can become empty** (Q-ST2).
4. If `SELECT id FROM stores WHERE household_id = ? AND name = ?` finds a row
   (ci/accent-insensitive): `200 {"id":<existing id>,"name":<requested spelling>}`,
   no write, **no broadcast**, no cache invalidation.
5. Else insert; invalidate the household's query cache; broadcast
   `STORES_UPDATED {}`; `201 {"id":"<uuid>","name":"<sanitised name>"}`.

### PUT /api/stores/:id/category-order  (zod style, since 0.4.0)

1. No household → `403 {"error":"Forbidden"}`; a store that is unknown or of
   another household → `404 {"error":"Not found"}`.
2. Schema `{ ids: string[] }`, each 1..36 chars, at most 500; may be empty.
3. Ids are kept in the given order if they name a category of the household or a
   built-in one; others and repeated ids are dropped silently. Nothing left →
   `category_order = NULL`.
4. Invalidate the household's query cache; broadcast `STORES_UPDATED {}`;
   `200 {"ok":true}`.

Deleting a category leaves its id in the order; clients skip ids they do not know.

### DELETE /api/stores/:id

No household → `403 {"error":"Forbidden"}`. Else `DELETE … WHERE id = ? AND
household_id = ?`, invalidate cache, broadcast `STORES_UPDATED {}`, `200
{"ok":true}` for any id (unknown/foreign: nothing deleted, still announced).
`list_stores` rows go with the store; items keep their `store_id` (Q-ST3).

### Quirks (stores)

- **Q-ST1** GET with household sets `Content-Type: application/json` (no charset).
- **Q-ST2** A name that is empty only after sanitising (`"   "`, `"<b></b>"`) is accepted: the first creates a store named `""` (201), later ones return it (200).
- **Q-ST3** After deleting a store, items keep the dangling `store_id`; `GET …/items` shows `store_id: <old>`, `store_name: null`.
- **Q-ST4** The duplicate answer echoes the requested spelling, the stored one stays.
- **Q-ST5** `DELETE` of unknown ids is 200 + broadcast.

---

## 3. Templates

Tables `templates(id, household_id, name VARCHAR(100), emoji VARCHAR(10) default '📋' NULL-able,
created_by, created_at)` and `template_items(id, template_id, name, quantity DECIMAL(10,2) default 1,
unit NULL, category_id NULL (no FK), sort_order)` (cascade on template delete).

### GET /api/templates

No household → `[]`. Else array ordered by `created_at DESC` (second resolution;
ties are not specified, tests backdate `created_at` to make the order observable):

```json
{"id","name","emoji","item_count":<n>,
 "items":[{"id","name","quantity":<number>,"unit":null|"…","category_id":null|"…","category_name":null|"…","category_emoji":null|"…"}],
 "created_at":"<iso>"}
```

`items` ordered by `sort_order`; category fields from LEFT JOIN `categories` on id.

### POST /api/templates  (lenient + sanitised)

1. No household → `400 {"error":"Join a household first"}`.
2. Invalid/empty JSON → `400 Invalid JSON`, JSON `null` → `400 Validation failed`
   (fixed after the Go port, 2026-12; was `Name is required` and a 500). After
   sanitising: `name` non-empty string else `400 {"error":"Name is required"}`
   (also `[]`, scalars).
3. If `items` is an array, each entry's `category_id`, when it is a string and not
   usable by the household (`categories.household_id = hh OR IS NULL`, so own
   categories **and global defaults** are usable), is replaced by `null` (dropped,
   not rejected). Non-string category ids are left as they are.
4. In one transaction: insert the template (`name` trimmed, `emoji = body.emoji || '📋'`,
   `created_by` = user), then for each array index `i` an item row unless
   `!item.name || typeof item.name !== 'string'` (position `i` is the **request
   index**, so skipped entries leave gaps in `sort_order`): `quantity = item.quantity ?? 1`
   (0 stays 0, `null` → 1, no clamping), `unit = item.unit ?? null` (`""` stays `""`),
   `category_id = item.category_id ?? null`, name trimmed. `items` that is not an
   array is ignored. An array element that is `null` throws inside the transaction →
   500, **nothing** is stored (Q-T1).
5. Broadcast `TEMPLATES_UPDATED {}`; `201 {"id","name":<trimmed>,"emoji":<given or '📋'>}`.

### PATCH /api/templates/:id  (lenient + sanitised)

1. No household → `403 {"error":"Forbidden"}`. 2. Not found in household → `404 {"error":"Not found"}` (before the body).
3. Fields: `name` is updated only when it is a non-empty string after sanitising
   (otherwise ignored silently); `emoji` whenever `!== undefined` (`""` and `null`
   are stored as given → `GET` shows `""`/`null`).
4. If `items` is an array: same category dropping as POST, then in the transaction
   **all items are deleted and re-inserted** (new ids; same skip/default rules;
   `[]` removes all). A non-array `items` leaves items untouched.
5. **No "nothing to update" error**: `{}` / unknown keys → still
   broadcast `TEMPLATES_UPDATED {}` and `200 {"ok":true}`. Invalid/empty JSON →
   `400 Invalid JSON`, JSON `null` body → `400 Validation failed` (both after the
   404 check; fixed after the Go port, 2026-12; invalid JSON used to be that
   no-op and `null` a 500).

### DELETE /api/templates/:id

No household → `403 Forbidden`; else delete where id and household (items
cascade), broadcast `TEMPLATES_UPDATED {}`, `200 {"ok":true}` for any id.

### POST /api/templates/:id/create-list

1. No household → `400 {"error":"Join a household first"}`.
2. Template not in household → `404 {"error":"Template not found"}`.
3. Body (not sanitised, optional): no body (or only whitespace) and a JSON `null`
   use the defaults (`body?.name`); a non-empty body that is not valid JSON →
   `400 {"error":"Invalid JSON"}` (fixed after the Go port, 2026-12; it used to
   be taken as `{}`). `name = body?.name?.trim() || template.name`; a **non-string**
   name throws → 500 (nothing created, Q-T2). `emoji = body?.emoji || template.emoji`.
   Tags in the name are kept (Q-T3).
4. Transaction: `sort_order = COALESCE(MIN(sort_order),0) - 1` over the household's
   lists (new list goes on top); insert list `(id, household, created_by = user,
   name, emoji, share_mode 'household', sort_order)`; copy every template item
   (ordered by `sort_order`) into `items` with new uuids, same name/quantity/unit/
   category, `added_by` = user, `sort_order` = the template item's `sort_order`
   (gaps preserved), price 0, unchecked.
5. Broadcast `LIST_UPDATED {"id":<list id>}`;
   `201 {"id":<list id>,"name":<list name>,"emoji":<list emoji>,"items_added":<n>}`.
   The template is unchanged.

### Quirks (templates)

- **Q-T1** A `null` entry in `items` → 500 and rollback.
- **Q-T2** `create-list` with a non-string `name` → 500.
- **Q-T3** `create-list` names are trimmed but not tag-stripped.
- **Q-T4** PATCH never reports "no fields" (invalid JSON is no longer a successful no-op, see Q-T5); unknown id on DELETE is 200 + broadcast.
- **Q-T5** (fixed after the Go port, 2026-12) Invalid JSON on POST/PATCH is `400 Invalid JSON` and a `null` body `400 Validation failed` (was "Name is required" / a no-op / a 500).
- **Q-T6** Item quantity is stored unclamped (0 and negatives allowed) while stock clamps.

---

## 4. Receipts: POST /api/receipts

`multipart/form-data`; **exempt from `MAX_BODY_BYTES`** (README §3 step 7); the
Bun default body limit (128 MiB) applies before the router. Order of checks:

1. No household → `400 {"error":"No household"}` (before the body is touched).
2. `req.formData()` — a body that is not valid multipart (JSON, garbage with a
   multipart header, `text/plain`, no content type) throws → `500
   {"error":"Internal server error"}` (Q-R1). A `application/x-www-form-urlencoded`
   body **is** parsed as a form: `image=x` has no file part → `400
   {"error":"Must be an image"}`.
3. `image` part must be a file whose type starts with `image/` else
   `400 {"error":"Must be an image"}` (missing part, text field, other types).
   **Stack artifact (Q-R2):** Bun derives `File.type` from the **file name
   extension** and ignores the part's `Content-Type` header: `scan.png` with
   `text/plain` or no type is accepted; `scan.txt`/`scan.pdf`/no extension with
   `image/png` is rejected; `scan.svg` + `image/png` is accepted. No content
   (magic number) check exists: any bytes are stored, an empty file too.
   The rule is exactly: take the text after the **last** `.` of the file name,
   lower-case it, look it up in the table below; the file is an image when the
   mapped type starts with `image/`. A name without a dot, ending in a dot, or
   consisting only of an extension (`.png`) has no extension and is not an image.
   **The Go port must embed this table; it must not use the OS mime files
   (`/etc/mime.types` etc.) or Go's `mime.TypeByExtension`, which differ** (for
   example `.jfif`, `.jif`, `.pjpeg`, `.cur`, `.jxl` are not images here, `.apng`,
   `.vtf`, `.psd`, `.heic` are). The table below is **complete for Bun 1.4.5**: it
   lists all 97 extensions that map to `image/*`. It was generated, not
   hand-picked: every distinct extension of `mime-db` plus `/etc/mime.types`
   (1,782 extensions, plus a few well-known image lookalikes) was probed with
   `Bun.file("scan.<ext>").type`, and the upload endpoint's accept/reject and
   stored extension were then compared with that result for every one of them
   (0 mismatches). Any extension not in the table is not an image. The 97
   entries are pinned by `tests/parity/templates-receipts.test.ts`:

   | Type | Extensions |
   |---|---|
   | `image/aces` | `exr` |
   | `image/apng` | `apng` |
   | `image/avci` | `avci` |
   | `image/avcs` | `avcs` |
   | `image/avif` | `avif` |
   | `image/cgm` | `cgm` |
   | `image/dicom-rle` | `drle` |
   | `image/emf` | `emf` |
   | `image/fits` | `fits` |
   | `image/g3fax` | `g3` |
   | `image/gif` | `gif` |
   | `image/heic` | `heic` |
   | `image/heic-sequence` | `heics` |
   | `image/heif` | `heif` |
   | `image/heif-sequence` | `heifs` |
   | `image/hej2k` | `hej2` |
   | `image/hsj2` | `hsj2` |
   | `image/ief` | `ief` |
   | `image/jls` | `jls` |
   | `image/jp2` | `jp2` `jpg2` |
   | `image/jpeg` | `jpe` `jpeg` `jpg` |
   | `image/jph` | `jph` |
   | `image/jphc` | `jhc` |
   | `image/jpx` | `jpf` `jpx` |
   | `image/jxr` | `jxr` |
   | `image/jxra` | `jxra` |
   | `image/jxrs` | `jxrs` |
   | `image/jxs` | `jxs` |
   | `image/jxsc` | `jxsc` |
   | `image/jxsi` | `jxsi` |
   | `image/jxss` | `jxss` |
   | `image/ktx` | `ktx` |
   | `image/ktx2` | `ktx2` |
   | `image/png` | `png` |
   | `image/prs.btif` | `btif` |
   | `image/prs.pti` | `pti` |
   | `image/sgi` | `sgi` |
   | `image/svg+xml` | `svg` `svgz` |
   | `image/t38` | `t38` |
   | `image/tiff` | `tif` `tiff` |
   | `image/tiff-fx` | `tfx` |
   | `image/vnd.adobe.photoshop` | `psd` |
   | `image/vnd.airzip.accelerator.azv` | `azv` |
   | `image/vnd.dece.graphic` | `uvg` `uvi` `uvvg` `uvvi` |
   | `image/vnd.djvu` | `djv` `djvu` |
   | `image/vnd.dwg` | `dwg` |
   | `image/vnd.dxf` | `dxf` |
   | `image/vnd.fastbidsheet` | `fbs` |
   | `image/vnd.fpx` | `fpx` |
   | `image/vnd.fst` | `fst` |
   | `image/vnd.fujixerox.edmics-mmr` | `mmr` |
   | `image/vnd.fujixerox.edmics-rlc` | `rlc` |
   | `image/vnd.ms-dds` | `dds` |
   | `image/vnd.ms-modi` | `mdi` |
   | `image/vnd.ms-photo` | `wdp` |
   | `image/vnd.net-fpx` | `npx` |
   | `image/vnd.pco.b16` | `b16` |
   | `image/vnd.tencent.tap` | `tap` |
   | `image/vnd.valve.source.texture` | `vtf` |
   | `image/vnd.wap.wbmp` | `wbmp` |
   | `image/vnd.xiff` | `xif` |
   | `image/webp` | `webp` |
   | `image/wmf` | `wmf` |
   | `image/x-3ds` | `3ds` |
   | `image/x-cmu-raster` | `ras` |
   | `image/x-cmx` | `cmx` |
   | `image/x-freehand` | `fh` `fh4` `fh5` `fh7` `fhc` |
   | `image/x-icon` | `ico` |
   | `image/x-jng` | `jng` |
   | `image/x-mrsid-image` | `sid` |
   | `image/x-ms-bmp` | `bmp` |
   | `image/x-pcx` | `pcx` |
   | `image/x-pict` | `pct` `pic` |
   | `image/x-portable-anymap` | `pnm` |
   | `image/x-portable-bitmap` | `pbm` |
   | `image/x-portable-graymap` | `pgm` |
   | `image/x-portable-pixmap` | `ppm` |
   | `image/x-rgb` | `rgb` |
   | `image/x-tga` | `tga` |
   | `image/x-xbitmap` | `xbm` |
   | `image/x-xpixmap` | `xpm` |
   | `image/x-xwindowdump` | `xwd` |

   Not images (400): `jfif jif pjpeg pjp cur jxl raw dng cr2 nef icns qoi bpg flif hdr xcf cdr
   webm mp4 mng pdf ai eps txt html js json zip jpgm jpgv mj2 mjp2 jpm avifs psb dcm jfi hdp`
   (sampled in the test) and every other extension not in the table above.
   Stored extension: `png` when the mapped type contains `png` (`png`, `apng`),
   `webp` when it contains `webp`, otherwise `jpg`.
4. `size > 8 * 1024 * 1024` → `413 {"error":"Image too large (max 8MB)"}` (JSON,
   security headers). Exactly 8 MiB is accepted.
5. `list_id` (string field; when truthy): must be a list of this household (any
   archived state) else `404 {"error":"List not found"}` (unknown, foreign or
   non-uuid text). A non-string/absent field = no list. Checked before `items`.
   **`list_id=""` is falsy, so no check, but the empty string is then inserted into
   `receipts.list_id` → FK violation → 500, after the file was written** (Q-R3).
6. `items` field (when non-empty string): `JSON.parse` failure → `400
   {"error":"Invalid items payload"}`. Parsed value that is not an array → `items`
   becomes `null`. Array: first 200 entries, each dropped unless it is an object
   (non-null; arrays count as objects and are dropped for lacking a name) with a
   non-empty trimmed string `name`; kept as
   `{"name":<trim, max 200 chars>,"quantity":max(0, Number(q)||0),"unit":<trimmed, max 20 chars>|null,"price":max(0, Number(p)||0)}`
   (`unit` must be a non-blank string, else null; numeric text is parsed).
7. `total` (when present and not `""`): `min(max(0, Number(total)||0), 99999999.99)`
   (junk and negatives → 0; `" "` → 0; a value above the `DECIMAL(10,2)` column
   maximum, `Infinity` from `"1e999"` included, clamps to `99999999.99`, Q-R7);
   absent or `""` → `null`.
8. Create `<UPLOAD_DIR>/receipts/` if needed (failure → `500 {"error":"Receipt storage is unavailable on the server"}`,
   **checked by reading**, `receipts.ts:80-82`: a failing `mkdirSync` of the upload
   directory cannot be provoked from outside). File name `<new uuid>.<ext>` with `ext = png` if the
   type contains `png`, else `webp` if it contains `webp`, else `jpg` (jpeg, gif,
   heic, svg → `jpg`); the bytes are written unchanged.
9. Insert `receipts(id, household_id, list_id|null, uploaded_by = user, image_ext, total, items JSON|null)`.
   `items` is stored as the sanitised JSON, or NULL when absent/non-array (an
   empty array is stored as `[]`). `total` is rounded by `DECIMAL(10,2)`.
10. Matching, only when a `list_id` was given and the sanitised `items` array is
    non-empty: read the list's **unchecked** items (`SELECT * FROM items WHERE
    list_id = ? AND is_checked = 0`, table order) and run the matcher (below).
    For each matched pair (in matcher order): `unit = line.quantity > 0 ?
    round(line.price / line.quantity * 100) / 100 : line.price`; call the shared
    check-off with `price = unit > 0 ? unit : keep the item's own price`:
    `UPDATE items SET is_checked=1, checked_by=<uploader>, checked_at=<now>, price=…`,
    item_history upsert (bought_count + 1, price, last_bought_at), stock increment
    by the **item's** quantity, then broadcast `ITEM_TOGGLED
    {itemId,listId,is_checked:true,checked_by:<uploader username>}` per match.
    If anything matched, the household's query cache is invalidated.
11. `201 {"id":<receipt id>,"total":<number|null, as computed (unrounded)>,"items":<sanitised array, [] when null>,
    "matches":null | {"matched":[{"line":<line name>,"item_id":…,"item_name":…}],"unmatched":[<line names>]}}`.
    `matches` is `null` unless step 10 ran. No broadcast for the upload itself.

### Matcher (`receiptMatch.ts`)

`normalize(s)`: lower-case; `ä→a ö→o ü→u ß→ss`; then digraphs `ae→a oe→o ue→u`;
every char outside `[a-z0-9 whitespace]` → space; split on whitespace; drop
tokens matching `^\d+([.,]\d+)?\s*(kg|g|gr|l|ml|cl|stk|stueck|stück|pack|pkg|er|x|%)?$`
(case-insens.) or the bare unit words `kg g gr l ml cl stk stueck stück pack pkg`; join with one space.

`score(a, b)` on normalised names: either empty → 0; equal → 100; same token
count and every token pair `stemEqual` (equal, or the shorter is ≥ 4 chars and a
prefix of the longer) → 90; else with `shorter`/`longer` by length: shorter ≥ 5
chars and `longer.startsWith(shorter)` → 75; shorter ≥ 5 and `longer.includes(shorter)` → 60; else 0.
Threshold: score ≥ 75. Boundaries pinned by tests: the stem rule needs the shorter
token ≥ 4 chars (`Brot`/`Brote` match, `Tee`/`Tees` not); prefix/contains need the
shorter name ≥ 5 chars (`Apfel`/`Apfel Gala` matches at 75, `Brot`/`Brot Dunkel` not,
`Bio Apfel` is 60 and not matched); token order matters; a bare `x` is **not** a
unit token (`Wasser 6 x` normalises to `wasser x`, score 75) while `6x`, `6er`,
`6`, `kg`, `Stk`, `1,5%`, `1.5L` are dropped; a name that normalises to nothing
(`Stk`, `500g`, item `Pack`) never matches; `Café` normalises to `caf` (other
accents become spaces).

Assignment: collect every (line, item) pair with score ≥ 75; stable-sort by score
descending (ties keep line order, then item order). Walk them: skip pairs whose
line or item is already claimed or whose line was marked ambiguous; a line is
**ambiguous** (left unmatched, marked) when another still-unclaimed item has the
same score for that line; otherwise claim. `matched` is in claim order (so
**sorted by score**, not by line order); `unmatched` = names of the lines that were
never claimed, in line order.

### Quirks (receipts)

- **Q-R1** Non-multipart body (JSON, text/plain, no content type) → 500; urlencoded → 400 "Must be an image".
- **Q-R2** Image type derived from file name extension (Bun's multipart parser); no magic-byte check.
- **Q-R3** `list_id=""` → 500 with an orphaned file on disk (no row).
- **Q-R4** A response `total` is the unrounded number; the DB keeps 2 decimals.
- **Q-R5** `matched` is ordered by score, not by line order.
- **Q-R6** The `items` field that is not an array is stored as NULL but answered as `[]`.
- **Q-R7** (fixed after the Go port, 2026-12) `total` is clamped to the
  `receipts.total DECIMAL(10,2)` maximum `99999999.99` before being written, so a
  larger number (or `Infinity` from `"1e999"`) is stored as the maximum instead
  of overflowing the column → 500. Line-item `quantity`/`price` live in the JSON
  column and are unaffected.

---

## 4b. Recipes: POST /api/recipes/import

Added after the port, so it has no TypeScript counterpart. Tests:
`tests/parity/recipes.test.ts`, `backend/internal/recipe/recipe_test.go`.

1. No household → `400 {"error":"Join a household first"}`.
2. Body `{url: string 1..2048}` (zod style). A missing scheme means `https://`.
   Not http(s), credentials in the URL or a host without a dot →
   `400 {"error":"Not a valid web address"}`.
3. The server downloads the page, at most 3 at once for the whole server; the
   others wait, within the same 8 s. Limits: 8 s, 4 MB, 5 redirects, ports 80 and 443,
   public IPv4 addresses only (devices at home often have global IPv6
   addresses, so those say nothing about being public). The address is checked
   at connect time, after DNS and for every redirect. Any failure, including a refused address and a status
   other than 200 → `502 {"error":"The page could not be loaded"}`, always the
   same, so the answer does not reveal what exists in the server's network.
4. The first schema.org `Recipe` with ingredients in the page's JSON-LD →
   `200 {title, servings: 1..100 | null, ingredients: string[] (max. 100)}`,
   as plain text. None → `422 {"error":"No recipe found on this page"}`.

Nothing is stored and nothing is broadcast. In demo mode every request answers
`200` with the same recipe and nothing is downloaded.

---

## 4c. Barcodes: /api/barcodes/:code

Added after the port (0.5.0). Tests: `tests/parity/barcodes.test.ts`,
`backend/internal/product/product_test.go`. Table `barcodes(household_id, code
VARCHAR(13), name VARCHAR(200), updated_at)`, primary key `(household_id, code)`.

`:code` is 8 to 13 digits, anything else is no route (`404`). 12 digits get a
leading zero. Not 8 or 13 digits then, a wrong check digit or only zeros →
`400 {"error":"Not a product barcode"}`. No household → `403 {"error":"Forbidden"}`,
before the code is checked.

- `GET` (`?lang=de`, anything else means `en`): the name this household gave the
  code → `200 {code, source:"household", name, brand:"", generic:"", amount:""}`
  with the normalised code. Without one, Open Food Facts is asked (6 s, only
  the code and the language are sent) → the same with `source:"openfoodfacts"`
  and what is known, each at most 200 characters of plain text. Not in there,
  or `PRODUCT_LOOKUP=off` as in this suite → `404 {"error":"Unknown barcode"}`.
  No usable answer → `502 {"error":"The product lookup is not available"}`.
- `PUT` body `{name: string 1..200}` (zod style, then sanitised; nothing left →
  `400 {"error":"Name is required"}`): sets or replaces the household's name →
  `200 {"ok":true}`. Nothing is broadcast.

In demo mode every `GET` answers `200` with the same product.

---

## 5. WebSocket /api/ws

Handled in `server.ts` **before the router**: for any method on both listeners
(`ws://…:80`, `wss://…:443`). No security headers, no CORS headers, no body-size
guard. Refusals are plain strings with `Content-Type: text/plain;charset=utf-8`.

**DDoS guard (fixed after the Go port, 2026-12)**: the request goes through the
same per-IP guard as every other path first (README §3 step 2 and "DDoS guard" in §6: it
counts towards `rl:<ip>` / the in-memory window, and a blocked IP gets the
guard's `429 "Too Many Requests"` with `Retry-After` instead of an upgrade).
Bun ran `/api/ws` outside the guard, so it was never rate-limited.

### Upgrade, in this order

0. DDoS guard (see above): blocked → `429 "Too Many Requests"` + `Retry-After`.
1. Per-IP cap: the client IP (README §4) already has **≥ 5** open sockets →
   `429 "Too many connections"` (even if the request has no session).
2. Demo mode → `503 "WebSocket disabled in demo mode"`.
3. Session lookup (same as HTTP: cookie `session`, cache, inactivity); no valid
   session **or no household** → `401 "Unauthorized"`.
4. `server.upgrade`; on success `101` with exactly `Upgrade: websocket`,
   `Connection: Upgrade`, `Sec-WebSocket-Accept` (+ stack headers); the counter is
   incremented right after. If the request is not a WebSocket handshake (e.g. a
   plain GET/POST) → `500 "WebSocket upgrade failed"`.

The connection is bound to the **household and session at connect time**.
**Re-validation (fixed after the Go port, 2026-12)**: every `WS_REVALIDATE_MS`
milliseconds (default 60000; unset, empty, 0 or invalid → default; the suite
runs with 500) the server re-checks every open socket against MySQL (not the
Redis session cache, so a session deleted by another pod is noticed): the
session must still pass the HTTP session checks (exists, not expired, not
inactive, not pending 2FA, user not locked) and its user must still be a
member of the socket's household. Otherwise the server closes the socket with
close code **4001**, reason `"Unauthorized"`, and sends it nothing more. So
logging out, a deleted session (e.g. password change), leaving the household
or being kicked closes the socket within one interval. Bun never re-checked
(old Q-W1). The frontend's reconnect then gets `401` (or joins the user's new
household).

### Per-IP counter

- Redis on: key `wsip:<ip>`; `INCR` after each successful upgrade (`EXPIRE 3600`
  when the result is 1), `DECR` on close (the key stays at `"0"`). The cap check
  is `GET wsip:<ip>` (if the key exists: `Number(value) < 5`).
- Redis off (or on Redis error): in-memory map with the same rule.
- Counts all sockets of that IP across both listeners and households.

### Client → server messages

Text or binary frames, parsed as JSON. `{"type":"PING"}` → server sends exactly
`{"type":"PONG"}` (text frame) to that socket only. Everything else (invalid JSON,
other types, `null`, arrays, other cases like `"ping"`) is ignored silently; the
connection stays open. Client messages are never broadcast. The server sends no
unsolicited **data** message (no hello, no JSON keepalive). Protocol-level
behavior is Bun's websocket defaults (`server.ts:29-36` configures none of
them): see "Protocol defaults" below.

### Protocol defaults (Bun, not configured by the app)

`src/api/server.ts` passes only the handlers to `Bun.serve`, so Bun's defaults
apply (documented in `node_modules/bun-types/serve.d.ts` lines 477 / 499 /
513 / 520 and `node_modules/bun-types/docs/runtime/http/websockets.mdx`
"Timeouts and limits" and the Reference block; the types package in the tree is
1.4.2, the behavior below was checked against the runtime 1.4.5):

- **`maxPayloadLength` = 16 MiB**: a message of exactly 16 MiB is accepted (and
  ignored as non-PING), one byte more closes the connection with close code
  **1009** (tested).
- **`perMessageDeflate` = off**: even if the client offers
  `Sec-WebSocket-Extensions: permessage-deflate` the 101 carries no
  `Sec-WebSocket-Extensions` header (tested).
- **`sendPings` = true**: the server sends WebSocket protocol ping frames on its
  own and answers client pings; these are control frames, not data messages, and
  client libraries answer them transparently. Not observable through the
  browser API, so **checked by reading**.
- **`idleTimeout` = 120 s**: a connection with no message, ping or pong for 120 s
  is closed by the server. **Checked by reading** (a test would need a ≥ 120 s
  wait). A Go port must keep the connection alive while protocol pings/pongs
  flow and drop it after 120 s of silence.
- `backpressureLimit` 16 MiB, `closeOnBackpressureLimit` false: not observable.

### Server → client messages (all `{"type":T,"payload":P}`)

Delivered to **every open socket of the household** (including the actor's own,
several sockets of one user, and members who have since left, Q-W1), after the
write is done and before the HTTP response is sent. Never to other households.
Rejected writes (4xx/5xx) send nothing. JSON key order is not part of the contract.

| Type | Payload | Sent after |
|---|---|---|
| `STOCK_UPDATED` | `{}` | stock POST / PATCH / DELETE (also unknown id); catalog delete when a stock row was removed |
| `ITEM_ADDED` | `{id, list_id, name, quantity, unit?, is_checked:false, listId}` (item add; `unit` key absent when none was given) | `POST /api/lists/:id/items` |
| `ITEM_ADDED` | `{id, list_id, name, quantity, unit:<unit\|null>, is_checked:false}` (no `listId`) | auto-replenish (before the `STOCK_UPDATED` of the same PATCH) |
| `ITEM_UPDATED` | `{itemId, listId}` | item PATCH that changes fields and has no `is_checked` key |
| `ITEM_UPDATED` | `{listId}` | item reorder; second message of list clear |
| `ITEM_TOGGLED` | `{itemId, listId, is_checked, checked_by:<acting username>}` | item PATCH with `is_checked` (alone or with other fields: only this message); each receipt match. On uncheck, a replenish `ITEM_ADDED` is sent **before** it |
| `ITEM_DELETED` | `{itemId, listId}` | item delete |
| `ITEM_DELETED` | `{listId}` | catalog (history) delete, one per affected list, before a possible `STOCK_UPDATED` |
| `LIST_UPDATED` | `{id, name}` | list create |
| `LIST_UPDATED` | `{id, <validated body fields>}` e.g. `{id,name,emoji,is_archived}` / `{id,store:null,store_ids:[]}` | list PATCH (unknown body keys not included) |
| `LIST_UPDATED` | `{reordered:true}` | `PUT /api/lists/order` |
| `LIST_UPDATED` | `{id, archived:true}` | list archive |
| `LIST_UPDATED` | `{id, cleared:true}` then `ITEM_UPDATED {listId}` | list clear |
| `LIST_UPDATED` | `{id}` | template create-list |
| `LIST_DELETED` | `{id}` | list delete |
| `STORES_UPDATED` | `{}` | store created (201 only) / deleted (any id) / its category order set |
| `TEMPLATES_UPDATED` | `{}` | template POST / PATCH (even a no-op) / DELETE (any id) |
| `CATEGORIES_UPDATED` | `{}` | category create / setup (even with an empty selection) / update |
| `HOUSEHOLD_UPDATED` | `{}` | join (to the existing members), settings PATCH, member role change, kick, leave (unless the leaver was the last member) |
| `PONG` | none (`{"type":"PONG"}`) | reply to PING |

Not announced: household create, invite rotate/link, item-history create/update,
duplicate store (200), receipts themselves (only their ticks), reads.

### Redis bridge (Redis mode only)

- Every `broadcast` first delivers to the local sockets, then **publishes** on the
  channel `hh:<household id>` the JSON `{"podId":"<uuid v4, one per process>","type":T,"payload":P}`
  (fire-and-forget; field order `podId, type, payload`).
- The publish happens for **every** broadcast, also when this process has no
  socket for the household at all (tested with no connection open).
- The process listens for other pods' messages on a separate connection. The
  Bun implementation does `SUBSCRIBE hh:<id>` when the first local socket of a
  household connects (one subscription per household, not per socket) and
  unsubscribes when the household's last socket closes. The reference count is
  per socket, whatever the close path (client close, error, idle timeout, 1009,
  re-validation): after the last local socket of a household closes, the pod
  is unsubscribed from `hh:<id>` (`PUBSUB NUMSUB` back to 0; fixed after the Go
  port, 2026-12, old Q-W2). **The observable
  contract is delivery, not the mechanism**: a `PSUBSCRIBE hh:*` held for the
  whole process is wire-compatible and acceptable. The tests accept either
  (`PUBSUB NUMSUB hh:<id>` ≥ 2 counting the test's own subscriber, or
  `PUBSUB NUMPAT` ≥ 1) and assert the subscribe/unsubscribe lifecycle only when
  the per-channel mechanism is detected.
- A received message is parsed; if `podId` equals the own id it is dropped (so a
  local delivery is never doubled); otherwise `{"type":envelope.type,"payload":envelope.payload}`
  (nothing else) is sent to the local sockets of the channel's household. Anything
  not parseable as JSON is ignored (`null` too). A missing `podId` is not "own"
  (delivered); a missing `payload` key leaves the key out of the delivered message.
- Without Redis (or demo) nothing is published or subscribed.

### Quirks (WebSocket)

- **Q-W1** (fixed after the Go port, 2026-12) Bun bound sockets to household/user at connect time and never re-checked them (leave/kick/logout kept delivering). Now re-validated every `WS_REVALIDATE_MS` and closed with 4001 "Unauthorized" (see "Upgrade"). Tested: leave, kick, logout, a session row deleted in MySQL, and a valid socket staying open across several rounds.
- **Q-W2** (fixed after the Go port, 2026-12) Bun incremented the subscription reference count per socket but decremented it once, so a household that ever had two sockets was never unsubscribed. Now one release per socket: tested with `PUBSUB NUMSUB hh:<id>` returning to 0 after four sockets closed by client close and by re-validation (Redis mode, per-channel mechanism).
- **Q-W3** `GET /api/ws` without an upgrade handshake is 500, not 400/426.
- **Q-W4** 429 (cap) is checked before the session, so an anonymous request on a saturated IP is 429.
- **Q-W5** The cap counter in Redis is only incremented after the upgrade returned, so the 6th connection can race the 5th's `INCR` (tests poll).

`/api/ws` behind the DDoS guard (fixed after the Go port, 2026-12) is tested: a
blocked IP gets `429 "Too Many Requests"` with `Retry-After` on a valid upgrade.

Checked by reading, not by tests: `idleTimeout` 120 s and the automatic protocol
pings (see Protocol defaults); the 1 h TTL refresh semantics beyond the
first `INCR`; a pod that dies leaves its `wsip` counters until the TTL; Redis
failures falling back to in-memory counting.

---

## 6. Demo mode (`DEMO_MODE=true`)

Active only when the variable is exactly `true`. No migrations, no cleanup
job, no Redis, no database queries (the database stays empty; `/health` still
reports `db: "connected"` because it only acquires a pool connection).

Pipeline position: after DDoS guard, OPTIONS, `/health`, static files (README §3
steps 2–5) and **before the body-size guard, the timeout and authentication**.
Applies to paths starting with `/api/` (with the trailing slash). `/api` and
`/apifoo…` do not start with `/api/`: they continue into the normal pipeline and
are `401 {"error":"Unauthorized"}` without a session (Q-D1). `/api/ws` never reaches
this handler (section 5: `503`).

All answers are JSON with the security headers; no cookie is ever set; the request
session/cookie is ignored. Decision order inside the handler:

1. `PUT` to `/api/lists/order`, to `/api/stores/<segment>/category-order` (since 0.4.0; sets that
   store's `category_order` to the known category ids, each once, or `null`)
   or to `/api/lists/<non-empty segment without "/">/items/order`
   (the segment is not validated): body read leniently (`json().catch(() => ({}))`);
   `ids` not an array (missing, `null`, string, object, invalid JSON, `[]` body) →
   `400 {"error":"Invalid body"}`. Else reorder in memory, answer
   `200 {"ok":true,"demo":true}`:
   - lists: `ids` that name known lists move to the front **in the order of `ids`**,
     the other lists follow in their current order. If no id names a known list,
     nothing changes.
   - items: the same rule applied to the items of **every** category group
     separately (ids of other groups are ignored per group).
   The order lives in process memory (shared by all clients, forgotten on restart)
   and is the only state demo mode has.
2. `GET` of an exact path (the query string is ignored, no filtering):
   `/api/auth/me`, `/api/households/me`, `/api/households/me/history`,
   `/api/categories`, `/api/categories/defaults` (same array as `/api/categories`),
   `/api/stores`, `/api/lists`, `/api/lists/archived`, `/api/stock`, `/api/templates`,
   `/api/search/items` → the fixtures below.
3. `GET /api/lists/<segment>/items` (any non-empty segment without `/`) → the one
   shared basket (`LIST_ITEMS`), for every list id.
4. `GET` under `/api/avatars/` → `404`, body `Not found`, `Content-Type:
   application/octet-stream` (+ security headers).
5. `POST /api/auth/logout` → `200 {"ok":true}` (no `demo` key, no cookie).
6. Any other `POST`/`PATCH`/`PUT`/`DELETE` → `200 {"ok":true,"demo":true}`; the body
   is never read (invalid JSON, 120 kB bodies, multipart uploads are fine);
   nothing is validated or stored.
7. Any other request (in practice: GET) → `200 []` (an empty JSON array) for every
   unmatched path under `/api/`.
(OPTIONS is the normal 204 preflight, answered earlier.)

### Fixtures (exact data in `tests/parity/demo.test.ts`)

Ids are `<n padded to 8 digits>-0000-4000-8000-000000000000`. Summary (`U(n)`):

- categories `U(1..8)`: Produce 🥦 1, Dairy & Eggs 🧈 2, Meat & Fish 🍖 3, Bakery 🥐 4,
  Beverages 🧃 6, Snacks 🍪 7, Personal Care 🧴 8, Cleaning 🧹 9 (`sort_order` after the emoji).
- members `U(31..34)` Demo/Marie (admin), Jonas/Anna (member), `avatar_url null`.
- stores `U(41..44)` Migros, Coop, Denner, Müller.
- `/api/auth/me`: `{id U(31), username "Demo", email "demo@stockd.local", avatar_url null, household_id U(70), household_role "admin", totp_enabled false}`.
- `/api/households/me`: `{id U(70), name "Demo Haushalt", invite_code "DEMO-1234", list_mode "rotating", archive_days 14, currency "EUR", role "owner", members}`
  (note `role: "owner"` here, not in the real API).
- lists `U(51..53)` Wocheneinkauf/Grillabend/Drogerie with stores, counts (8/3, 12/3, 5/1) and 4/2/3 members; archived `U(54)` Weihnachten (`archived_at "2026-07-20T10:00:00.000Z"`).
- basket: 3 groups (Produce, Dairy & Eggs, Bakery) with items `U(101..108)`; `price` is a unit price; `checked_by "Marie"` on checked items, `added_by "Demo"`, `note null`.
- stock `U(200..211)` (12 rows, `target_quantity` may be null, `updated_at "2026-08-03T07:00:00.000Z"`, no `min_quantity`/`auto_replenish` fields),
  history `U(300..309)` (`bought_count` 12 down to 3, no quantity/unit fields),
  search `U(400..415)` (every third entry has one `lists` element for list `U(51)`), templates `U(61..63)` with items `U(500…)`, no `created_at`.

### Quirks (demo)

- **Q-D1** `/api` and `/apifoo` are not demo paths (401).
- **Q-D2** `GET /api/categories/defaults` and `/api/categories` return the same array; `search/items` ignores `q` and `category_id`.
- **Q-D3** `POST /api/auth/logout` answers without `demo:true`; every other write has it.
- **Q-D4** The 404 for avatars is `application/octet-stream`.
- **Q-D5** Reordering lists/items and a store's categories is the only state; item order applies to all lists.
- **Q-D6** A JSON `null` body on the order routes throws before the router's try/catch (not asserted; unspecified behavior).
