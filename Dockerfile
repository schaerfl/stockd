# Stage 1: Build
FROM oven/bun:1-alpine AS builder
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

# Stage 2: Production
FROM oven/bun:1-alpine AS runner
# Links the image to this repo on ghcr.io. A LABEL must follow a FROM:
# before the first stage it is not part of any build stage and docker fails
# with "no build stage in current context".
LABEL org.opencontainers.image.source=https://github.com/schaerfl/stockd
# UID/GID are pinned so the k8s podSecurityContext fsGroup can match them.
# Letting adduser -S pick an id makes the number depend on the base image and
# silently breaks write access to a mounted volume when it shifts.
RUN apk add --no-cache openssl \
 && addgroup -S -g 10001 appgroup \
 && adduser  -S -u 10001 -G appgroup appuser
WORKDIR /app
COPY --from=builder /app/dist         ./dist
COPY --from=builder /app/src/api      ./src/api
COPY --from=builder /app/src/shared   ./src/shared
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./
# Only src/api is copied above, so the uploads tree does not exist yet. It must
# be created before the USER switch: /app is root-owned, so appuser could not
# mkdir here at runtime. Set UPLOAD_DIR to a mounted volume to keep avatars
# across restarts — this path lives in the container's writable layer.
RUN mkdir -p /app/src/uploads/avatars && chown -R appuser:appgroup /app/src/uploads
USER appuser
EXPOSE 80 443
CMD ["bun", "run", "src/api/server.ts"]
