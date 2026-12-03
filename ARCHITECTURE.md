# Stockd architecture

<!-- graph: stockd -->

Stockd is a household shopping list and inventory app. The React client and
Bun API ship in one image. MySQL owns persistent data. Redis and Quickwit are
optional accelerators, and demo mode uses in-memory fixtures.

## Components

| ID | Component | Source |
| --- | --- | --- |
| frontend | React routes, session bootstrap and query cache | [App](src/frontend/App.tsx) |
| api-client | Same-origin, cookie-authenticated HTTP requests | [API client](src/frontend/lib/api.ts) |
| receipt-ui | Client-side OCR, receipt parsing and review before upload | [Receipt page](src/frontend/pages/Receipt.tsx), [parser](src/frontend/lib/receiptParse.ts) |
| live-client | WebSocket connection and query invalidation | [WebSocket hook](src/frontend/hooks/useWebSocket.ts) |
| server | Bun HTTP/HTTPS listeners, startup and WebSocket upgrade | [Server](src/api/server.ts) |
| router | API dispatch, request guards and static app serving | [Router](src/api/router.ts) |
| accounts | Registration, sessions, profiles, password reset and TOTP | [Auth routes](src/api/routes/auth.ts), [session middleware](src/api/middleware/auth.ts) |
| households | Household membership, invites and settings | [Household routes](src/api/routes/households.ts) |
| lists | List lifecycle, ordering and archiving | [List routes](src/api/routes/lists.ts) |
| items | Item changes, categories, history and search | [Item routes](src/api/routes/items.ts) |
| stores | Household stores | [Store routes](src/api/routes/stores.ts) |
| stock | Inventory and auto-replenishment | [Stock routes](src/api/routes/stock.ts), [replenishment policy](src/api/lib/replenish.ts) |
| templates | Reusable lists and creation from templates | [Template routes](src/api/routes/templates.ts) |
| receipts | Receipt photo storage and reconciliation with list items | [Receipt routes](src/api/routes/receipts.ts), [matching](src/api/lib/receiptMatch.ts) |
| realtime | Household WebSocket broadcasts and cross-pod pub/sub | [WebSocket routes](src/api/routes/ws.ts) |
| mysql | MySQL pool and durable household data | [Connection](src/api/db/connection.ts), [schema reference](docs/DATABASE.md) |
| migrations | Schema initialization and upgrades | [Migration runner](src/api/db/migrate.ts), [SQL migrations](src/api/db/migrations) |
| redis | Optional cache and coordination client | [Redis integration](src/api/lib/redis.ts) |
| quickwit | Optional search index for candidate item names | [Quickwit integration](src/api/lib/quickwit.ts) |
| demo | In-memory API responses and seed fixtures | [Demo handler](src/api/demo/index.ts), [fixtures](src/api/demo/fixtures.ts) |
| image | Combined Vite build and Bun runtime image | [Dockerfile](Dockerfile) |
| ci | Jenkins version tagging, image build and GHCR publishing | [Jenkinsfile](Jenkinsfile), [package metadata](package.json) |
| compose | Local Compose stack with app and MySQL | [Compose](docker-compose.yml) |

## Dependencies

| From | Relationship | To | Evidence |
| --- | --- | --- | --- |
| frontend | uses | api-client | [App](src/frontend/App.tsx) |
| frontend | loads | receipt-ui | [App](src/frontend/App.tsx) |
| frontend | starts | live-client | [App](src/frontend/App.tsx) |
| receipt-ui | uploads reviewed receipt via | api-client | [Receipt page](src/frontend/pages/Receipt.tsx) |
| api-client | sends HTTP requests to | server | [HTTP client](src/frontend/lib/api.ts) |
| live-client | upgrades /api/ws on | server | [WebSocket hook](src/frontend/hooks/useWebSocket.ts) |
| server | dispatches HTTP to | router | [Request handler](src/api/server.ts) |
| server | authenticates socket upgrades via | accounts | [Request handler](src/api/server.ts) |
| server | delegates sockets to | realtime | [WebSocket setup](src/api/server.ts) |
| server | runs at startup | migrations | [Startup](src/api/server.ts) |
| router | applies session guards and dispatches to | accounts | [Router](src/api/router.ts) |
| router | dispatches to | households | [Router](src/api/router.ts) |
| router | dispatches to | lists | [Router](src/api/router.ts) |
| router | dispatches to | items | [Router](src/api/router.ts) |
| router | dispatches to | stores | [Router](src/api/router.ts) |
| router | dispatches to | stock | [Router](src/api/router.ts) |
| router | dispatches to | templates | [Router](src/api/router.ts) |
| router | dispatches to | receipts | [Router](src/api/router.ts) |
| router | uses in demo mode | demo | [Router](src/api/router.ts) |
| accounts | persists users and sessions in | mysql | [Auth routes](src/api/routes/auth.ts), [session middleware](src/api/middleware/auth.ts) |
| households | persists membership in | mysql | [Household routes](src/api/routes/households.ts) |
| lists | persists list data in | mysql | [List routes](src/api/routes/lists.ts) |
| items | persists item data in | mysql | [Item routes](src/api/routes/items.ts) |
| items | queries and updates optional search index | quickwit | [Item routes](src/api/routes/items.ts) |
| items | caches category queries and invalidates caches via | redis | [Item routes](src/api/routes/items.ts) |
| items | updates inventory on completion via | stock | [Item routes](src/api/routes/items.ts) |
| items | broadcasts item changes via | realtime | [Item routes](src/api/routes/items.ts) |
| stores | persists household stores in | mysql | [Store routes](src/api/routes/stores.ts) |
| stores | caches store queries via | redis | [Store routes](src/api/routes/stores.ts) |
| stock | persists inventory in | mysql | [Stock routes](src/api/routes/stock.ts) |
| stock | broadcasts stock changes via | realtime | [Stock routes](src/api/routes/stock.ts) |
| templates | persists templates in | mysql | [Template routes](src/api/routes/templates.ts) |
| receipts | stores receipt metadata in | mysql | [Receipt routes](src/api/routes/receipts.ts) |
| receipts | checks off matching list items via | items | [Receipt routes](src/api/routes/receipts.ts) |
| realtime | bridges broadcasts between replicas via | redis | [WebSocket routes](src/api/routes/ws.ts) |
| migrations | evolves the schema in | mysql | [Migration runner](src/api/db/migrate.ts) |
| image | packages the SPA | frontend | [Dockerfile](Dockerfile) |
| image | starts | server | [Dockerfile](Dockerfile) |
| ci | builds and publishes | image | [Jenkinsfile](Jenkinsfile) |
| compose | builds the app from | image | [Compose](docker-compose.yml) |
| compose | starts a local | mysql | [Compose](docker-compose.yml) |

## Where to start

- For an endpoint change, follow the [API contract](docs/API.md) to the router,
  the domain route and its matching frontend API client method.
- For schema changes, start with the numbered migrations and the queries that
  use the affected tables. Review the [database reference](docs/DATABASE.md).
- For runtime settings and deployment, start with [parameters](docs/PARAMETERS.md).
- For authentication changes, read the [security notes](docs/SECURITY.md) and
  trace both the HTTP session middleware and WebSocket upgrade.
