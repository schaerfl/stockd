# stockd

Application source. The container image is built and published to
`ghcr.io/schaerfl/` by Jenkins.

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
