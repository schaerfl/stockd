# API

The web app talks to the server over a JSON API under `/api` and one
WebSocket. Both are served on the same origin as the app. The route table is
[`backend/internal/server/router.go`](../backend/internal/server/router.go).

This page lists what exists. Exact request bodies, responses and edge cases
are in [`tests/parity/contract/`](../tests/parity/contract/README.md).

Auth column: **public** = no session, **session** = logged in, **household** =
logged in and member of a household, **admin** = household admin. IDs in paths
are lower-case UUIDs.

## Auth and account

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/register` | public | Create an account (`201`, no session; log in afterwards) |
| POST | `/api/auth/login` | public | Log in. `200` + cookie, or `202 {requires2fa, tempToken}` when 2FA is on |
| POST | `/api/auth/2fa/challenge` | public | Finish a 2FA login with `tempToken` and a code; sets the cookie |
| POST | `/api/auth/forgot-password` | public | Mail a reset link; always the same answer |
| POST | `/api/auth/reset-password` | public | Set a new password with the mailed token; ends all sessions |
| POST | `/api/auth/logout` | session | End the current session |
| GET | `/api/auth/me` | session | Current user with household ID and role |
| PATCH | `/api/auth/profile` | session | Change username or email |
| POST | `/api/auth/password` | session | Change password; ends other sessions unless `sign_out_other_sessions: false` |
| POST | `/api/auth/avatar` | session | Upload an avatar (raw body, `Content-Type: image/*`, max 5 MB) |
| GET | `/api/avatars/:userId` | session | Fetch a user's avatar |
| DELETE | `/api/auth/account` | session | Delete the account (password required) |
| POST | `/api/auth/2fa/setup` | session | Generate a TOTP secret and QR URI |
| POST | `/api/auth/2fa/verify` | session | Confirm the first code and enable 2FA |
| DELETE | `/api/auth/2fa` | session | Disable 2FA |

## Households

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/households` | session | Create a household; the creator becomes admin |
| POST | `/api/households/join` | session | Join with an invite code |
| GET | `/api/invite/:id` | public | Resolve an invite link to its code and household name |
| GET | `/api/households/me` | household | Household, settings and members (admins also get the invite code) |
| PATCH | `/api/households/me` | admin | Settings: name, list mode (`static`/`rotating`), archive days, currency, replenish list |
| POST | `/api/households/invite/rotate` | admin | New invite code, valid 48 h |
| POST | `/api/households/invite/link` | household | New invite link, valid 24 h |
| POST | `/api/households/leave` | household | Leave the household |
| PATCH | `/api/households/members/:userId` | admin | Change a member's role (`admin`/`member`) |
| DELETE | `/api/households/members/:userId` | admin | Remove a member |

## Lists and items

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/lists` | household | Active lists |
| GET | `/api/lists/archived` | household | Archived lists |
| POST | `/api/lists` | household | Create a list |
| PUT | `/api/lists/order` | household | Reorder lists |
| PATCH | `/api/lists/:id` | household | Name, emoji, stores, archived flag |
| DELETE | `/api/lists/:id` | household | Delete a list |
| POST | `/api/lists/:id/archive` | household | Archive a list |
| POST | `/api/lists/:id/clear` | household | Uncheck every item (stock unchanged) |
| GET | `/api/lists/:id/items` | household | Items of a list |
| POST | `/api/lists/:id/items` | household | Add an item |
| PATCH | `/api/lists/:id/items/:itemId` | household | Edit, check or uncheck an item (checking adds it to stock) |
| PUT | `/api/lists/:id/items/order` | household | Reorder items |
| DELETE | `/api/lists/:id/items/:itemId` | household | Remove an item |

## Catalogue, categories and search

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/households/me/history` | household | Item catalogue, most bought first (`?q=` filters, max 20) |
| POST | `/api/items/history` | household | Add a catalogue entry |
| PATCH | `/api/items/history/:id` | household | Edit a catalogue entry |
| DELETE | `/api/items/history/:id` | household | Delete an entry with its stock row and active-list items |
| GET | `/api/search/items` | household | Fuzzy item search (`?q=`, optional `&category_id=`) |
| GET | `/api/categories` | household | The household's categories |
| POST | `/api/categories` | household | Create a category |
| PATCH | `/api/categories/:id` | household | Edit a category |
| GET | `/api/categories/defaults` | session | The built-in default categories |
| POST | `/api/categories/setup` | household | Copy chosen defaults into the household |

## Stock, stores, templates, receipts, recipes, barcodes

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/stock` | household | Stock entries |
| POST | `/api/stock` | household | Add or merge a stock entry, optionally with an expiry date |
| PATCH | `/api/stock/:id` | household | Change quantity, target, minimum, auto-replenish or expiry date |
| DELETE | `/api/stock/:id` | household | Delete a stock entry |
| GET | `/api/stores` | household | Stores, each with its own category order |
| POST | `/api/stores` | household | Create a store |
| PUT | `/api/stores/:id/category-order` | household | Set the order of categories in a store |
| DELETE | `/api/stores/:id` | household | Delete a store |
| GET | `/api/templates` | household | Templates with their items |
| POST | `/api/templates` | household | Create a template |
| PATCH | `/api/templates/:id` | household | Edit a template |
| DELETE | `/api/templates/:id` | household | Delete a template |
| POST | `/api/templates/:id/create-list` | household | Create a list from a template |
| POST | `/api/receipts` | household | Store a receipt photo (multipart `image`, max 8 MB) with the lines read on the device (`items`, `total`); with `list_id`, ticks off matching items |
| POST | `/api/recipes/import` | household | Read the recipe behind `url` from the page's schema.org data: `{title, servings, ingredients[]}`. Stores nothing. `422` when the page has no recipe, `502` when it cannot be loaded |
| GET | `/api/barcodes/:code` | household | Name of the product behind an EAN-13, EAN-8 or UPC-A: the household's own, else from Open Food Facts (`?lang=de`): `{code, source, name, brand, generic, amount}`. `404` when unknown, `502` when the lookup fails |
| PUT | `/api/barcodes/:code` | household | Remember the household's `name` for the product |

## Other

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/health` | public | `{"status":"ok","db":"connected"\|"disconnected","uptime":s}`, always `200` |
| GET | `/api/ws` | household | WebSocket, see below |
| OPTIONS | any | public | CORS preflight, `204` |

Any other path outside `/api` serves the web app (`index.html` for unknown
paths).

## Authentication

A successful login sets the cookie `session`: a random ID that refers to a row
in the `sessions` table.

```
session=<id>; HttpOnly; SameSite=Lax; Path=/; Max-Age=<SESSION_MAX_AGE_DAYS in s>   (+ Secure in production)
```

Every non-public `/api` route checks the cookie first and answers
`401 {"error":"Unauthorized"}` before anything else, even for unknown paths.
Without a household, list-style `GET`s return `[]` and the rest answer `400`,
`403` or `404`. Admin-only routes answer `403 {"error":"Forbidden"}`.

## Errors and limits

- **Error shape:** `{"error":"<message>"}`. Validation failures:
  `400 {"error":"Validation failed","details":{"<field>":["<message>"]}}`.
  Unparseable JSON: `400 {"error":"Invalid JSON"}`. In production a `500` says
  only `Internal server error`.
- **Rate limit:** more than `RATE_LIMIT_RPS` requests per IP in 60 s gives
  `429 Too Many Requests` (plain text, `Retry-After`) for `RATE_LIMIT_BLOCK_SECS`.
  Login lockouts are `429` JSON with `Retry-After`.
- **Body size:** JSON bodies over `MAX_BODY_BYTES` get `413 Payload Too Large`
  (plain text). Avatars: 5 MB, receipts: 8 MB, hard cap 128 MiB.
- **Timeout:** an API request running longer than `REQUEST_TIMEOUT_MS` gets
  `408 Request Timeout`.

## WebSocket

`GET /api/ws` with the session cookie. The user must belong to a household.

| Answer | When |
|---|---|
| `101` | Upgraded |
| `401 Unauthorized` | No valid session or no household |
| `429 Too many connections` | 5 sockets already open from this IP |
| `503` | Demo mode (the app polls instead) |

The socket receives every change in the household, including the sender's own.
Messages are JSON `{"type": "...", "payload": {...}}`. Payloads are hints: the
client refetches the affected data.

| Type | Payload |
|---|---|
| `LIST_UPDATED` | `id` plus what changed (`name`, `archived`, `cleared`, …), or `{reordered: true}` |
| `LIST_DELETED` | `id` |
| `ITEM_ADDED` | the new item plus `listId` |
| `ITEM_UPDATED` | `listId`, sometimes `itemId` |
| `ITEM_TOGGLED` | `itemId`, `listId`, `is_checked`, `checked_by` (username) |
| `ITEM_DELETED` | `listId`, sometimes `itemId` |
| `STOCK_UPDATED` | `{}` |
| `CATEGORIES_UPDATED` | `{}` |
| `STORES_UPDATED` | `{}` |
| `TEMPLATES_UPDATED` | `{}` |
| `HOUSEHOLD_UPDATED` | `{}` |

The client may send `{"type":"PING"}`; the server answers `{"type":"PONG"}`.
Other client messages are ignored. Every `WS_REVALIDATE_MS` the server checks
each socket's session and membership and closes stale ones with code `4001`.
After 104 s of silence the server pings; a socket silent for 120 s is closed. With Redis, messages reach sockets on
every replica (channel `hh:<householdId>`).

## Exact behaviour

The contract files describe every status code, body field and quirk:

- [Global rules: config, pipeline, headers, errors](../tests/parity/contract/README.md)
- [Auth, sessions, 2FA, households, invites](../tests/parity/contract/auth-households.md)
- [Lists, items, categories, search, catalogue](../tests/parity/contract/lists-items.md)
- [Stock, stores, templates, receipts, WebSocket, demo](../tests/parity/contract/stock-stores-templates-receipts-ws-demo.md)
