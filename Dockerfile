# syntax=docker/dockerfile:1.7

# -----------------------------------------------------------------------------
# Stage 1: Build frontend assets & compile native Node modules on Alpine
# -----------------------------------------------------------------------------
FROM node:22-alpine AS builder

WORKDIR /app

# Build toolchain required to compile native addons (e.g. better-sqlite3) on musl
RUN apk add --no-cache python3 make g++

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then \
      npm ci --no-audit --no-fund; \
    else \
      npm install --no-audit --no-fund; \
    fi

COPY . .

# Build production Vite frontend bundle and prune dev-only packages
RUN npm run build && npm prune --omit=dev

# -----------------------------------------------------------------------------
# Stage 2: Minimal Alpine production runtime (non-root)
# -----------------------------------------------------------------------------
FROM node:22-alpine AS runner

LABEL org.opencontainers.image.title="Archivium" \
      org.opencontainers.image.description="Self-hosted document management system with OCR, searchable archival PDFs, calendar sync, and optional AI pipeline"

WORKDIR /app

# Runtime libraries only: libstdc++ for better-sqlite3/esbuild, tini for PID 1, su-exec & shadow for PUID/PGID
RUN apk add --no-cache libstdc++ ca-certificates tzdata tini su-exec shadow

ENV NODE_ENV=production \
    PORT=3000 \
    PUID=1000 \
    PGID=1000 \
    TZ=Europe/Berlin \
    SQLITE_PATH=/app/data/archivium.db

# Copy runtime dependencies, compiled frontend, and server code
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/server ./server
COPY --from=builder --chown=node:node /app/server.ts ./server.ts
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/tsconfig.json ./tsconfig.json
COPY --from=builder --chown=node:node /app/metadata.json ./metadata.json
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# Prepare writable persistent data directories and executable entrypoint
RUN chmod +x /usr/local/bin/docker-entrypoint.sh && \
    mkdir -p /app/data/uploads /app/data/archives && \
    chown -R node:node /app/data

EXPOSE 3000

VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/v1/health', { signal: AbortSignal.timeout(4000) }).then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
CMD ["./node_modules/.bin/tsx", "server.ts"]
