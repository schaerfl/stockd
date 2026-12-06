# Stage 1: frontend (Vite bundle). Runs on the build host's own architecture:
# the output is static files, so there is nothing to emulate under qemu when
# Jenkins builds a foreign-arch image.
FROM --platform=$BUILDPLATFORM oven/bun:1-alpine AS frontend
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY vite.config.ts vite-env.d.ts tsconfig.json ./
COPY src/frontend ./src/frontend
COPY src/shared   ./src/shared
RUN bun run build

# Stage 2: Go backend, cross-compiled. Also pinned to $BUILDPLATFORM: Go
# cross-compiles natively (no cgo, no qemu), TARGETOS/TARGETARCH come from
# `buildx --platform`. Migrations are embedded, so the binary is all it takes.
FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS gobuild
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src/backend
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags "-s -w" -o /out/stockd ./cmd/stockd

# Stage 3: Production. The only stage that is built per target platform
# (linux/arm64 for the Raspberry Pi, linux/amd64 as well).
FROM alpine:3.22 AS runner
# Links the image to this repo on ghcr.io. A LABEL must follow a FROM:
# before the first stage it is not part of any build stage and docker fails
# with "no build stage in current context".
LABEL org.opencontainers.image.source=https://github.com/schaerfl/stockd
# ca-certificates: SMTP over TLS/STARTTLS and Quickwit need the system roots.
# openssl is not needed any more, the self-signed TLS fallback is generated in
# Go.
# UID/GID are pinned so the k8s podSecurityContext fsGroup can match them.
# Letting adduser -S pick an id makes the number depend on the base image and
# silently breaks write access to a mounted volume when it shifts.
RUN apk add --no-cache ca-certificates \
 && addgroup -S -g 10001 appgroup \
 && adduser  -S -u 10001 -G appgroup appuser
# The server resolves dist/ and the default upload dir (src/uploads) against
# its working directory, so it must start from /app.
WORKDIR /app
COPY LICENSE ./LICENSE
COPY --from=gobuild  /out/stockd ./stockd
COPY --from=frontend /app/dist   ./dist
# The uploads tree does not exist yet. It must be created before the USER
# switch: /app is root-owned, so appuser could not mkdir here at runtime. Set
# UPLOAD_DIR to a mounted volume to keep avatars across restarts — this path
# lives in the container's writable layer.
RUN mkdir -p /app/src/uploads/avatars && chown -R appuser:appgroup /app/src/uploads
USER appuser
EXPOSE 80 443
CMD ["/app/stockd"]
