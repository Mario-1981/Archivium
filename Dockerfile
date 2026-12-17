# syntax=docker/dockerfile:1.7

# -----------------------------------------------------------------------------
# Stage 1: Build platform-independent frontend bundle natively on BUILDPLATFORM
# Avoids running Vite/Rolldown/Tailwind Oxide/Workbox under QEMU arm64 emulation
# (which triggers SIGILL / "Illegal instruction" in multi-arch builds).
# -----------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM node:22-alpine AS frontend-builder

WORKDIR /app

RUN apk add --no-cache python3 make g++

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then \
      npm ci --no-audit --no-fund; \
    else \
      npm install --no-audit --no-fund; \
    fi

COPY . .

RUN npm run build

# -----------------------------------------------------------------------------
# Stage 2: Install production Node dependencies & compile native addons
# (e.g. better-sqlite3) for the target architecture (linux/amd64, linux/arm64)
# -----------------------------------------------------------------------------
FROM node:22-alpine AS deps

WORKDIR /app

# Build toolchain required to compile native addons (e.g. better-sqlite3) on musl
RUN apk add --no-cache python3 make g++

COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then \
      npm ci --omit=dev --no-audit --no-fund; \
    else \
      npm install --omit=dev --no-audit --no-fund; \
    fi

# -----------------------------------------------------------------------------
# Stage 3: Minimal Alpine production runtime (non-root)
# -----------------------------------------------------------------------------
FROM node:22-alpine AS runner

LABEL org.opencontainers.image.title="Archivium" \
      org.opencontainers.image.description="Self-hosted document management system with OCR, searchable archival PDFs, calendar sync, and optional AI pipeline"

WORKDIR /app

# Runtime libraries only: libstdc++ for better-sqlite3/esbuild, tini for PID 1, su-exec & shadow for PUID/PGID
RUN apk add --no-cache libstdc++ ca-certificates tzdata tini su-exec shadow && \
    ln -snf /usr/share/zoneinfo/Europe/Berlin /etc/localtime && \
    printf '%s\n' 'Europe/Berlin' > /etc/timezone

ENV NODE_ENV=production \
    PORT=3000 \
    PUID=1000 \
    PGID=1000 \
    TZ=Europe/Berlin \
    SQLITE_PATH=/app/data/archivium.db

# Copy target-arch production dependencies, natively built frontend, and server code
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=frontend-builder --chown=node:node /app/dist ./dist
COPY --chown=node:node server ./server
COPY --chown=node:node server.ts ./server.ts
COPY --chown=node:node package.json ./package.json
COPY --chown=node:node tsconfig.json ./tsconfig.json
COPY --chown=node:node metadata.json ./metadata.json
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
