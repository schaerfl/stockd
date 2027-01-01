<h1 align="center">stockd</h1>

<p align="center">
  Self-hosted shopping lists and household stock, shared live with everyone you live with.<br>
  Mobile-first web app · one Go binary · MySQL · runs on a Raspberry Pi.
</p>

<p align="center">
  <img src="docs/images/home.png" width="200" alt="Home screen">
  <img src="docs/images/list.png" width="200" alt="A shopping list">
  <img src="docs/images/stock.png" width="200" alt="Stock overview">
  <img src="docs/images/dark.png" width="200" alt="Dark mode">
</p>

## Features

- **Shared lists, live.** Everyone in a household sees changes instantly, grouped by category or by store.
- **Stock that keeps itself up to date.** Ticking an item off adds it to your stock; items running low go back on a list automatically if you want. Best-before dates show what to use first.
- **Item catalogue** with typo-tolerant search, prices per store, and reusable templates.
- **Barcode scanner.** Scan groceries into stock, out of it or onto a list; names come from Open Food Facts and from what your household calls them.
- **Recipes to lists.** Paste a link or the ingredients, pick the servings, and what is missing at home goes on a list.
- **Receipt scanning** on the phone itself: the photo is read on-device, matching items are ticked off.
- **Accounts** with optional two-factor login, invites by link, English and German, light and dark mode.
- **Installable** as an app on your home screen (PWA).

## Quick start

Try it without a database (demo data, no login):

```bash
docker run --rm -p 8443:443 -e DEMO_MODE=true ghcr.io/schaerfl/stockd   # then open https://localhost:8443
```

Run it for real:

```bash
cp .env.example .env      # set DB_PASSWORD, MYSQL_ROOT_PASSWORD and SESSION_SECRET (openssl rand -hex 32)
docker compose pull && docker compose up -d
```

The image is `ghcr.io/schaerfl/stockd` (linux/amd64 and linux/arm64); pin a release with `STOCKD_VERSION=v0.1.3` in `.env`.

Open `https://<your-host>` and register: the first user creates a household and invites the others.
Details, TLS, backups and Kubernetes: [docs/install.md](docs/install.md).

## Docs

| | |
|---|---|
| [Install](docs/install.md) | Docker Compose, TLS, updates, backups, Kubernetes |
| [Configuration](docs/configuration.md) | Every environment variable |
| [Development](docs/development.md) | Local setup, tests, project layout |
| [API](docs/API.md) · [Database](docs/DATABASE.md) · [Security](docs/SECURITY.md) | Reference |
| [Architecture](ARCHITECTURE.md) | Components and how they connect |
| [Roadmap](roadmap/README.md) | Ideas for what comes next |

## Built with

Go · React · TypeScript · Vite · MySQL · optional Redis and Quickwit · tesseract.js · zxing-wasm

## License

[GPL-3.0](LICENSE)

The app uses [Phosphor Icons](https://phosphoricons.com/) under the
[MIT License](src/frontend/public/licenses/phosphor-icons.txt).
