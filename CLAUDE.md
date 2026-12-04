# stockd

Self-hosted shopping lists and household stock: a Go backend (`backend/`) and a
React frontend (`src/frontend`) shipped as one container image. Docs for users
and contributors are in `docs/`; keep them in step with the code.

## Architecture graph

Start with [ARCHITECTURE.md](ARCHITECTURE.md) to find the affected components,
dependencies and source files. Update the linked graph in the same change when
components, dependency relationships or their source paths change. Preserve
stable component IDs.

## Always update the docs

A user-visible or operational change is not finished until `docs/` matches:
new or changed environment variables in `docs/configuration.md`, install or
deployment changes in `docs/install.md`, endpoints in `docs/API.md`, schema
changes in `docs/DATABASE.md`. Exact backend behaviour is pinned by the
contract in `tests/parity/contract/` and the parity suite; update both when
behaviour changes on purpose.

## Changelog

`src/frontend/changelog.ts` is the app's version source of truth and drives the
"what's new" modal shown once per rollout.

**Any change a user would notice gets a changelog bullet.** Prepend an entry to
`CHANGELOG` (newest first), bump `version` in `package.json` to match, and write
the bullets in both `en` and `de` — plain user-facing language, no file paths or
identifiers. Purely internal work (refactors, CI, dependency bumps) gets no
entry.

`bun test` fails on a malformed entry: wrong order, duplicate version, mismatched
`en`/`de` length, or a version that disagrees with `package.json`.

## Versioning

`version` in `package.json` is `MAJOR.MINOR.PATCH` and is the **only** place a
version number is chosen. Everything else derives from it: the changelog entry
it must match, and the image tag CI publishes (`v0.1.0`).

The app is pre-1.0 and versioning restarted at `0.1.0` on 2026-09-23, so while
MAJOR stays `0`:

| Bump | When |
|---|---|
| MINOR | a new feature, or a change that invalidates stored data |
| PATCH | fixes and polish |

A version is published once. A rebuild of the same version — base image bump, CI
fix, anything with no changelog entry — is tagged `v0.1.0-2`, `v0.1.0-3`, … and
the bare `v0.1.0` keeps pointing at the release; CI picks the revision by
reading the tag list back from the registry. So internal work needs no bump and still
gets a distinct image, while anything user-visible must bump the version, which
is the same rule the changelog already imposes.

Tags are never reused or deleted, so a deployment can pin an exact one and
roll back by changing it.

## Build

The image is multi-arch, **linux/arm64 and linux/amd64**, published to
`ghcr.io/schaerfl/stockd` by CI (`Jenkinsfile`) as `v<version>` and `latest`.

- The `Dockerfile` has three stages: frontend (Bun), Go build, runtime
  (alpine). The frontend and Go stages run on `$BUILDPLATFORM` and
  cross-compile (`GOOS/GOARCH=$TARGET*`, no cgo), so only the small alpine
  stage runs per target. Never run those two stages on the target platform.
- The binary is `/app/stockd`, started from `/app`; it runs as UID/GID 10001
  and binds 80 and 443 itself.
- The CI's project-structure check requires `backend/go.mod`,
  `backend/cmd/stockd/main.go`, `src/frontend/index.html` and
  `vite.config.ts`; update the `Jenkinsfile` when those move.
- Never hardcode credentials; CI takes them from its credential store.
