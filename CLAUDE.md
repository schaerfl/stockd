# stockd

Application source. The container image is built and published to
`ghcr.io/schaerfl/` by Jenkins.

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

## Build pipeline

The `Jenkinsfile` runs as an ephemeral Kubernetes pod on an amd64
node, with a `dind` sidecar declared inline.

- Wrap Docker steps in `container('build')` — a bare `sh` runs in the `jnlp`
  container, which has no docker binary.
- The image must be built for **linux/arm64**: it runs on arm64 hosts.
  `docker buildx build --platform linux/arm64 --push`. Building for the agent's
  native amd64 produces an image that pulls fine and then dies with
  `exec format error`.
- `--push` publishes directly; a cross-arch image cannot be loaded into the
  local daemon, so `docker images` shows nothing afterwards. Verify with
  `docker buildx imagetools inspect`.
- Credentials come from `withCredentials` (`github-token` for ghcr.io,
  `jenkins-github-ssh` for cloning). Never hardcode a token.
