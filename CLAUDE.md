# stockd

Application source. The container image is built and published to
`ghcr.io/schaerfl/` by Jenkins.

## Architecture graph

Start with [ARCHITECTURE.md](ARCHITECTURE.md) to find the affected components,
dependencies and source files. Update the linked graph in the same change when
components, dependency relationships or their source paths change. Preserve
stable component IDs and use `repo:component` for cross-repository edges.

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
it must match, the image tag Jenkins publishes (`v0.1.0`).

The app is pre-1.0 and versioning restarted at `0.1.0` on 2026-09-23, so while
MAJOR stays `0`:

| Bump | When |
|---|---|
| MINOR | a new feature, or a change that invalidates stored data |
| PATCH | fixes and polish |

A version is published once. A rebuild of the same version — base image bump, CI
fix, anything with no changelog entry — is tagged `v0.1.0-2`, `v0.1.0-3`, … and
the bare `v0.1.0` keeps pointing at the release; Jenkins picks the revision by
reading the tag list back from ghcr.io. So internal work needs no bump and still
gets a distinct image, while anything user-visible must bump the version, which
is the same rule the changelog already imposes.

Tags are never reused or deleted, so a rollback only has to pin an older
tag.

## Build pipeline

The `Jenkinsfile` runs as an ephemeral Kubernetes pod on an amd64
node, with a `dind` sidecar declared inline.

- Wrap Docker steps in `container('build')` — a bare `sh` runs in the `jnlp`
  container, which has no docker binary.
- The image is multi-arch, **linux/arm64 and linux/amd64**: the image runs on
  arm64 and amd64 hosts.
  `docker buildx build --platform linux/arm64,linux/amd64 --push`, as the
  `TARGET_PLATFORM` parameter of the Jenkinsfile does. Dropping the platform
  the pod runs on produces an image that pulls fine and then dies with
  `exec format error`.
- The backend is the Go server in `backend/` (single static binary, started
  as `/app/stockd` from `/app`). The `Dockerfile` has three stages: frontend
  (Bun), Go build, runtime (alpine). The frontend and Go stages run on
  `$BUILDPLATFORM` and cross-compile (`GOOS/GOARCH=$TARGET*`, no cgo), so only
  the small alpine stage is built per target under qemu. Never run those two
  stages on the target platform.
- The `Validate Project Structure` stage requires `backend/go.mod`,
  `backend/cmd/stockd/main.go`, `src/frontend/index.html` and `vite.config.ts`;
  update it when those move.
- `--push` publishes directly; a cross-arch image cannot be loaded into the
  local daemon, so `docker images` shows nothing afterwards. Verify with
  `docker buildx imagetools inspect`.
- Credentials come from `withCredentials` (`github-token` for ghcr.io,
  `jenkins-github-ssh` for cloning). Never hardcode a token.
- The `Resolve Image Tag` stage reads `package.json` — see **Versioning**. The
  `IMAGE_TAG` parameter overrides it for a one-off rebuild; leave it empty
  otherwise.
