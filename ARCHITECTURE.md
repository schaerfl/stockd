# Stockd architecture

<!-- graph: stockd -->

Stockd is a household shopping list and inventory app. The React client and
Go API ship in one image. MySQL owns persistent data. Redis and Quickwit are
optional accelerators, and demo mode uses in-memory fixtures.

## Components

| ID | Component | Source |
| --- | --- | --- |
| frontend | React routes, session bootstrap and query cache | [App](src/frontend/App.tsx) |
| ui-icons | Phosphor glyphs for navigation, actions and categories | [Icon mappings](src/frontend/lib/ui-icons.ts) |
| api-client | Same-origin, cookie-authenticated HTTP requests | [API client](src/frontend/lib/api.ts) |
| receipt-ui | Client-side OCR, receipt parsing and review before upload | [Receipt page](src/frontend/pages/Receipt.tsx), [parser](src/frontend/lib/receiptParse.ts) |
| recipe-ui | Recipe page: reads ingredient lines, scales them and adds the chosen ones to a list | [Recipe page](src/frontend/pages/RecipeImport.tsx), [parser](src/frontend/lib/ingredientParse.ts), [shelf guesses](src/frontend/lib/foodCategory.ts) |
| scan-ui | Barcode scanner: reads the camera on the device, names the product and moves it into or out of stock or onto a list | [Scanner sheet](src/frontend/components/ScanSheet.tsx), [reader](src/frontend/lib/barcode.ts), [name suggestions](src/frontend/lib/productNames.ts) |
| live-client | WebSocket connection and query invalidation | [WebSocket hook](src/frontend/hooks/useWebSocket.ts) |
| server | Go HTTP/HTTPS listeners, startup and WebSocket upgrade | [Entry point](backend/cmd/stockd/main.go), [server](backend/internal/server/server.go) |
| router | API dispatch, request guards and static app serving | [Router](backend/internal/server/router.go), [static files](backend/internal/server/static.go) |
| accounts | Registration, sessions, profiles, password reset and TOTP | [Auth routes](backend/internal/routes/auth.go), [sessions](backend/internal/auth/session.go) |
| households | Household membership, invites and settings | [Household routes](backend/internal/routes/households.go) |
| lists | List lifecycle, ordering and archiving | [List routes](backend/internal/routes/lists.go) |
| items | Item changes, categories, history and search | [Item routes](backend/internal/routes/items.go) |
| stores | Household stores | [Store routes](backend/internal/routes/stores.go) |
| stock | Inventory and auto-replenishment | [Stock routes](backend/internal/routes/stock.go), [replenishment policy](backend/internal/replenish/replenish.go) |
| templates | Reusable lists and creation from templates | [Template routes](backend/internal/routes/templates.go) |
| receipts | Receipt photo storage and reconciliation with list items | [Receipt routes](backend/internal/routes/receipts.go), [matching](backend/internal/receiptmatch/receiptmatch.go) |
| recipes | Fetches a recipe page from the public internet and reads its schema.org data | [Recipe route](backend/internal/routes/recipes.go), [fetcher and reader](backend/internal/recipe) |
| barcodes | Remembers a household's names for barcodes and looks up new ones in Open Food Facts | [Barcode routes](backend/internal/routes/barcodes.go), [lookup](backend/internal/product/product.go) |
| realtime | Household WebSocket broadcasts and cross-pod pub/sub | [WebSocket routes](backend/internal/routes/ws.go), [pub/sub](backend/internal/pubsub/pubsub.go) |
| mysql | MySQL pool and durable household data | [Connection](backend/internal/db/db.go), [schema reference](docs/DATABASE.md) |
| migrations | Schema initialization and upgrades | [Migration runner](backend/internal/db/migrate.go), [SQL migrations](backend/internal/db/migrations) |
| redis | Optional cache and coordination client | [Redis integration](backend/internal/redisx/redis.go) |
| quickwit | Optional search index for candidate item names | [Quickwit integration](backend/internal/quickwit/quickwit.go) |
| demo | In-memory API responses and seed fixtures | [Demo handler](backend/internal/demo/demo.go), [fixtures](backend/internal/demo/fixtures.go) |
| image | Vite build, Go cross-compile and Alpine runtime image | [Dockerfile](Dockerfile) |
| ci | Jenkins version tagging, image build and GHCR publishing | [Jenkinsfile](Jenkinsfile), [package metadata](package.json) |
| compose | Compose stacks: full (app, MySQL, Redis, optional Quickwit) and demo | [Compose](docker-compose.yml), [demo](docker-compose.demo.yml) |

## Dependencies

| From | Relationship | To | Evidence |
| --- | --- | --- | --- |
| frontend | uses | api-client | [App](src/frontend/App.tsx) |
| frontend | uses | ui-icons | [Tab bar](src/frontend/components/TabBar.tsx), [category icons](src/frontend/lib/icons.tsx) |
| frontend | loads | receipt-ui | [App](src/frontend/App.tsx) |
| frontend | starts | live-client | [App](src/frontend/App.tsx) |
| receipt-ui | uploads reviewed receipt via | api-client | [Receipt page](src/frontend/pages/Receipt.tsx) |
| frontend | loads | recipe-ui | [App](src/frontend/App.tsx) |
| recipe-ui | imports recipes and adds items via | api-client | [Recipe page](src/frontend/pages/RecipeImport.tsx) |
| frontend | opens | scan-ui | [Stock page](src/frontend/pages/Stock.tsx), [add page](src/frontend/pages/AddItem.tsx) |
| scan-ui | names products and changes stock and lists via | api-client | [Scanner sheet](src/frontend/components/ScanSheet.tsx) |
| api-client | sends HTTP requests to | server | [HTTP client](src/frontend/lib/api.ts) |
| live-client | upgrades /api/ws on | server | [WebSocket hook](src/frontend/hooks/useWebSocket.ts) |
| server | dispatches HTTP to | router | [Request handler](backend/internal/server/server.go) |
| server | authenticates socket upgrades via | accounts | [Request handler](backend/internal/server/server.go) |
| server | delegates sockets to | realtime | [WebSocket setup](backend/internal/server/server.go) |
| server | runs at startup | migrations | [Startup](backend/internal/server/server.go) |
| router | applies session guards and dispatches to | accounts | [Router](backend/internal/server/router.go) |
| router | dispatches to | households | [Router](backend/internal/server/router.go) |
| router | dispatches to | lists | [Router](backend/internal/server/router.go) |
| router | dispatches to | items | [Router](backend/internal/server/router.go) |
| router | dispatches to | stores | [Router](backend/internal/server/router.go) |
| router | dispatches to | stock | [Router](backend/internal/server/router.go) |
| router | dispatches to | templates | [Router](backend/internal/server/router.go) |
| router | dispatches to | receipts | [Router](backend/internal/server/router.go) |
| router | dispatches to | recipes | [Router](backend/internal/server/router.go) |
| router | dispatches to | barcodes | [Router](backend/internal/server/router.go) |
| router | uses in demo mode | demo | [Router](backend/internal/server/router.go), [static files](backend/internal/server/static.go) |
| accounts | persists users and sessions in | mysql | [Auth routes](backend/internal/routes/auth.go), [sessions](backend/internal/auth/session.go) |
| households | persists membership in | mysql | [Household routes](backend/internal/routes/households.go) |
| lists | persists list data in | mysql | [List routes](backend/internal/routes/lists.go) |
| items | persists item data in | mysql | [Item routes](backend/internal/routes/items.go) |
| items | queries and updates optional search index | quickwit | [Item routes](backend/internal/routes/items.go) |
| items | caches category queries and invalidates caches via | redis | [Item routes](backend/internal/routes/items.go) |
| items | updates inventory on completion via | stock | [Item routes](backend/internal/routes/items.go) |
| items | broadcasts item changes via | realtime | [Item routes](backend/internal/routes/items.go) |
| stores | persists household stores in | mysql | [Store routes](backend/internal/routes/stores.go) |
| stores | caches store queries via | redis | [Store routes](backend/internal/routes/stores.go) |
| stock | persists inventory in | mysql | [Stock routes](backend/internal/routes/stock.go) |
| stock | broadcasts stock changes via | realtime | [Stock routes](backend/internal/routes/stock.go) |
| templates | persists templates in | mysql | [Template routes](backend/internal/routes/templates.go) |
| receipts | stores receipt metadata in | mysql | [Receipt routes](backend/internal/routes/receipts.go) |
| receipts | checks off matching list items via | items | [Receipt routes](backend/internal/routes/receipts.go) |
| barcodes | persists names in | mysql | [Barcode routes](backend/internal/routes/barcodes.go) |
| realtime | bridges broadcasts between replicas via | redis | [WebSocket routes](backend/internal/routes/ws.go) |
| migrations | evolves the schema in | mysql | [Migration runner](backend/internal/db/migrate.go) |
| image | packages the SPA | frontend | [Dockerfile](Dockerfile) |
| image | starts | server | [Dockerfile](Dockerfile) |
| ci | builds and publishes | image | [Jenkinsfile](Jenkinsfile) |
| compose | builds the app from | image | [Compose](docker-compose.yml) |
| compose | starts a local | mysql | [Compose](docker-compose.yml) |
| compose | starts a local | redis | [Compose](docker-compose.yml) |
| compose | optionally starts a local | quickwit | [Compose](docker-compose.yml) |

## Where to start

- For an endpoint change, follow the [API reference](docs/API.md) and the
  [API contract](tests/parity/contract/README.md) to the router,
  the domain route and its matching frontend API client method.
- For schema changes, start with the numbered migrations and the queries that
  use the affected tables. Review the [database reference](docs/DATABASE.md).
- For runtime settings and deployment, start with [configuration](docs/configuration.md)
  and [install](docs/install.md).
- For authentication changes, read the [security notes](docs/SECURITY.md) and
  trace both the HTTP session middleware and WebSocket upgrade.
