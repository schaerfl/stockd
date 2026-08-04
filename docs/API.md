# API Reference

Base URL: `https://<host>/api`

All endpoints that require authentication expect a valid session cookie (`stockd_session`). Responses use `Content-Type: application/json` unless noted otherwise.

---

## Authentication

### POST /api/auth/register

Register a new user account.

**Request body**

| Field    | Type   | Required | Description          |
|----------|--------|----------|----------------------|
| username | string | yes      | Display name         |
| email    | string | yes      | Unique email address |
| password | string | yes      | Plain-text password  |

**Responses**

| Status | Description                        |
|--------|------------------------------------|
| 201    | User created, session cookie set   |
| 400    | Validation error                   |
| 409    | Email already registered           |

---

### POST /api/auth/login

Authenticate with email and password.

**Request body**

| Field    | Type   | Required | Description         |
|----------|--------|----------|---------------------|
| email    | string | yes      | Registered email    |
| password | string | yes      | Plain-text password |

**Responses**

| Status | Description                                                                  |
|--------|------------------------------------------------------------------------------|
| 200    | Login successful — returns user object, session cookie set                   |
| 200    | 2FA required — returns `{ requires2fa: true, tempToken: "<token>" }`         |
| 400    | Validation error                                                             |
| 401    | Invalid credentials                                                          |
| 429    | Rate limit exceeded (per-user or per-IP lockout)                             |

---

### POST /api/auth/logout

Invalidate the current session.

**Requires:** authentication

**Responses**

| Status | Description          |
|--------|----------------------|
| 200    | Session destroyed    |
| 401    | Not authenticated    |

---

### GET /api/auth/me

Return the currently authenticated user's profile.

**Requires:** authentication

**Responses**

| Status | Description                    |
|--------|--------------------------------|
| 200    | Returns user object            |
| 401    | Not authenticated              |

---

## Two-Factor Authentication (TOTP)

### POST /api/auth/2fa/setup

Begin TOTP setup for the authenticated user. Generates a new secret and returns a provisioning URI.

**Requires:** authentication

**Responses**

| Status | Description                                      |
|--------|--------------------------------------------------|
| 200    | Returns `{ uri: "<otpauth-uri>", secret: "<base32>" }` |
| 401    | Not authenticated                                |
| 409    | 2FA is already enabled                           |

---

### POST /api/auth/2fa/verify

Confirm TOTP setup by submitting a valid code from the authenticator app. Activates 2FA on the account.

**Requires:** authentication

**Request body**

| Field | Type   | Required | Description           |
|-------|--------|----------|-----------------------|
| code  | string | yes      | 6-digit TOTP code     |

**Responses**

| Status | Description                  |
|--------|------------------------------|
| 200    | 2FA enabled successfully     |
| 400    | Invalid or expired code      |
| 401    | Not authenticated            |

---

### POST /api/auth/2fa/challenge

Complete a login that requires 2FA. Exchange a `tempToken` (from `/api/auth/login`) and a valid TOTP code for a full session.

**Request body**

| Field     | Type   | Required | Description                        |
|-----------|--------|----------|------------------------------------|
| tempToken | string | yes      | Short-lived token from login step  |
| code      | string | yes      | 6-digit TOTP code                  |

**Responses**

| Status | Description                              |
|--------|------------------------------------------|
| 200    | Authentication complete, session cookie set |
| 400    | Invalid or expired `tempToken` or code   |
| 429    | Rate limit exceeded                      |

---

### DELETE /api/auth/2fa

Disable TOTP on the account.

**Requires:** authentication

**Request body**

| Field    | Type   | Required | Description                |
|----------|--------|----------|----------------------------|
| password | string | yes      | Current account password   |
| code     | string | yes      | Valid 6-digit TOTP code    |

**Responses**

| Status | Description              |
|--------|--------------------------|
| 200    | 2FA disabled             |
| 400    | Invalid password or code |
| 401    | Not authenticated        |

---

## Households

### POST /api/households

Create a new household. The creator becomes the household admin.

**Requires:** authentication

**Request body**

| Field | Type   | Required | Description       |
|-------|--------|----------|-------------------|
| name  | string | yes      | Household name    |

**Responses**

| Status | Description                          |
|--------|--------------------------------------|
| 201    | Household created, returns household |
| 400    | Validation error                     |
| 409    | User already belongs to a household  |

---

### POST /api/households/join

Join an existing household using an invite code.

**Requires:** authentication

**Request body**

| Field       | Type   | Required | Description          |
|-------------|--------|----------|----------------------|
| invite_code | string | yes      | Household invite code |

**Responses**

| Status | Description                         |
|--------|-------------------------------------|
| 200    | Joined successfully                 |
| 400    | Invalid or expired invite code      |
| 409    | User already belongs to a household |

---

### GET /api/households/me

Return the authenticated user's household details including all members.

**Requires:** authentication

**Responses**

| Status | Description                              |
|--------|------------------------------------------|
| 200    | Returns household object with member list |
| 401    | Not authenticated                        |
| 404    | User has no household                    |

---

### POST /api/households/invite/rotate

Regenerate the household invite code, invalidating the previous one.

**Requires:** authentication, household admin

**Responses**

| Status | Description                |
|--------|----------------------------|
| 200    | Returns new invite code    |
| 401    | Not authenticated          |
| 403    | Not a household admin      |

---

### GET /api/households/me/history

Return the purchase history for the household, optionally filtered by a search query.

**Requires:** authentication

**Query parameters**

| Parameter | Type   | Required | Description              |
|-----------|--------|----------|--------------------------|
| q         | string | no       | Search term (item name)  |

**Responses**

| Status | Description                     |
|--------|---------------------------------|
| 200    | Returns array of history entries |
| 401    | Not authenticated               |

---

## Lists

### GET /api/lists

Return all shopping lists accessible to the authenticated user.

**Requires:** authentication

**Responses**

| Status | Description           |
|--------|-----------------------|
| 200    | Returns array of lists |
| 401    | Not authenticated     |

---

### POST /api/lists

Create a new shopping list.

**Requires:** authentication

**Request body**

| Field      | Type     | Required | Description                                            |
|------------|----------|----------|--------------------------------------------------------|
| name       | string   | yes      | List name                                              |
| emoji      | string   | no       | Emoji icon for the list                                |
| store      | string   | no       | Associated store name                                  |
| share_mode | string   | no       | `private`, `household`, or `shared` (default: `private`) |
| member_ids | number[] | no       | User IDs to share with (for `shared` mode)             |

**Responses**

| Status | Description             |
|--------|-------------------------|
| 201    | Returns created list    |
| 400    | Validation error        |
| 401    | Not authenticated       |

---

### PATCH /api/lists/:id

Update a list's metadata.

**Requires:** authentication

**Path parameters**

| Parameter | Type   | Description |
|-----------|--------|-------------|
| id        | number | List ID     |

**Request body**

Any subset of the fields accepted by `POST /api/lists`.

**Responses**

| Status | Description             |
|--------|-------------------------|
| 200    | Returns updated list    |
| 400    | Validation error        |
| 401    | Not authenticated       |
| 403    | Insufficient permission |
| 404    | List not found          |

---

### DELETE /api/lists/:id

Delete a list and all its items.

**Requires:** authentication

**Path parameters**

| Parameter | Type   | Description |
|-----------|--------|-------------|
| id        | number | List ID     |

**Responses**

| Status | Description             |
|--------|-------------------------|
| 200    | List deleted            |
| 401    | Not authenticated       |
| 403    | Insufficient permission |
| 404    | List not found          |

---

## List Items

### GET /api/lists/:id/items

Return all items for a list, grouped by category.

**Requires:** authentication

**Path parameters**

| Parameter | Type   | Description |
|-----------|--------|-------------|
| id        | number | List ID     |

**Responses**

| Status | Description                              |
|--------|------------------------------------------|
| 200    | Returns items grouped by category object |
| 401    | Not authenticated                        |
| 403    | Insufficient permission                  |
| 404    | List not found                           |

---

### POST /api/lists/:id/items

Add an item to a list.

**Requires:** authentication

**Path parameters**

| Parameter | Type   | Description |
|-----------|--------|-------------|
| id        | number | List ID     |

**Request body**

| Field       | Type   | Required | Description                     |
|-------------|--------|----------|---------------------------------|
| name        | string | yes      | Item name                       |
| quantity    | number | no       | Quantity (default: 1)           |
| unit        | string | no       | Unit label (e.g. kg, pcs)       |
| category_id | number | no       | Category ID                     |
| note        | string | no       | Free-text note                  |

**Responses**

| Status | Description           |
|--------|-----------------------|
| 201    | Returns created item  |
| 400    | Validation error      |
| 401    | Not authenticated     |
| 403    | Insufficient permission |
| 404    | List not found        |

---

### PATCH /api/lists/:id/items/:itemId

Update an item (name, quantity, unit, category, note, checked state).

**Requires:** authentication

**Path parameters**

| Parameter | Type   | Description |
|-----------|--------|-------------|
| id        | number | List ID     |
| itemId    | number | Item ID     |

**Request body**

Any subset of the fields accepted by `POST /api/lists/:id/items`, plus `checked` (boolean).

**Responses**

| Status | Description             |
|--------|-------------------------|
| 200    | Returns updated item    |
| 400    | Validation error        |
| 401    | Not authenticated       |
| 403    | Insufficient permission |
| 404    | Item not found          |

---

### DELETE /api/lists/:id/items/:itemId

Remove an item from a list.

**Requires:** authentication

**Path parameters**

| Parameter | Type   | Description |
|-----------|--------|-------------|
| id        | number | List ID     |
| itemId    | number | Item ID     |

**Responses**

| Status | Description             |
|--------|-------------------------|
| 200    | Item deleted            |
| 401    | Not authenticated       |
| 403    | Insufficient permission |
| 404    | Item not found          |

---

## Categories

### GET /api/categories

Return all categories available to the authenticated user (global + household-specific).

**Requires:** authentication

**Responses**

| Status | Description              |
|--------|--------------------------|
| 200    | Returns array of categories |
| 401    | Not authenticated        |

---

## Receipts

Receipt photos captured at checkout. The image bytes are stored on the server
under `UPLOAD_DIR/receipts/`; the database row holds the OCR-parsed,
human-corrected line items and the total spent.

### POST /api/receipts

Upload a receipt photo with the confirmed scan results. This is a
`multipart/form-data` request, not JSON, and is exempt from the 64KB body cap
(images up to 8MB).

**Requires:** authentication

**Form fields**

| Field   | Type   | Required | Description                                                        |
|---------|--------|----------|--------------------------------------------------------------------|
| image   | file   | yes      | Receipt photo (jpeg, png or webp, max 8MB)                          |
| items   | string | no       | JSON array of `{ name, quantity, unit, price }` (unit may be null)  |
| total   | number | no       | Total spent, as confirmed by the user                               |
| list_id | string | no       | Attach the receipt to a list (must belong to the household)         |

**Responses**

| Status | Description                              |
|--------|------------------------------------------|
| 201    | Returns `{ id, total, items, matches }`  |
| 400    | Not an image / invalid items payload     |
| 401    | Not authenticated                        |
| 404    | `list_id` not found in this household    |
| 413    | Image larger than 8MB                    |

When both `list_id` and `items` are present, the receipt lines are matched
against the list's unchecked items (conservative normalized name match;
ambiguous lines are skipped). Matched items are checked off through the same
code path as the manual toggle (stock increment, history upsert, realtime
broadcast) and the scanned unit price (line total ÷ quantity) is written back
to the item and its `item_history` entry. `matches` is then
`{ matched: [{ line, item_id, item_name }], unmatched: [line names] }`,
otherwise `null`.

---

### GET /api/receipts

List receipt metadata for the household, newest first.

**Requires:** authentication

**Query parameters**

| Parameter | Type   | Required | Description                        |
|-----------|--------|----------|------------------------------------|
| list_id   | string | no       | Only receipts attached to this list |

**Responses**

| Status | Description                                        |
|--------|----------------------------------------------------|
| 200    | Returns array of `{ id, list_id, total, items, created_at }` |
| 401    | Not authenticated                                  |

---

### GET /api/receipts/:id/image

Serve the receipt photo itself. Scoped to the caller's household.

**Requires:** authentication

**Responses**

| Status | Description                |
|--------|----------------------------|
| 200    | Image bytes (image/*)      |
| 401    | Not authenticated          |
| 404    | Receipt not found          |

---

## WebSocket

### /api/ws

Establish a real-time sync connection. The connection is authenticated via the session cookie and requires the user to belong to a household.

**Protocol:** WebSocket (`ws://` or `wss://`)

**Connection**

A valid session cookie must be present. The server closes the connection with code `4401` if the session is invalid or `4403` if the user has no household.

**Server-to-client events**

All messages are JSON objects with a `type` field.

| Event type    | Description                                          | Payload fields                        |
|---------------|------------------------------------------------------|---------------------------------------|
| ITEM_TOGGLED  | An item's checked state was changed                  | `listId`, `itemId`, `checked`, `userId` |
| ITEM_ADDED    | A new item was added to a list                       | `listId`, `item`                      |
| ITEM_DELETED  | An item was removed from a list                      | `listId`, `itemId`                    |
| LIST_UPDATED  | A list's metadata was changed                        | `list`                                |

Events are broadcast to all household members connected to the same list, except the originating client.

---

## Health

### GET /health

Simple liveness check. Does not require authentication.

**Responses**

| Status | Description            |
|--------|------------------------|
| 200    | Returns `{ status: "ok" }` |
