# Tools base image reference. Defaults to a bare tag for local builds against a
# locally-tagged tools image; the deploy overrides it with the Artifact
# Registry-qualified ref via --build-arg so this file stays registry-agnostic.
ARG TOOLS_IMAGE=clack:tools

# Build stage
FROM node:22-alpine AS builder

WORKDIR /app

# Copy package files and install dependencies
COPY package*.json ./
RUN npm ci

# Copy source and build
COPY src/ ./src/
COPY tsconfig.json tsconfig.build.json ./
RUN npm run build

# Built-in sidecar proxy (data/sidecars.json kinds googleIap, header and
# oauthClientCredentials): the proxy, the shared entry schema and zod, nothing else from the app.
FROM node:22-alpine AS sidecar-proxy
WORKDIR /app
COPY --from=builder /app/dist/sidecarProxy ./dist/sidecarProxy
COPY --from=builder /app/dist/sidecars/schema.js ./dist/sidecars/schema.js
COPY --from=builder /app/node_modules/zod ./node_modules/zod
COPY --from=builder /app/package.json ./package.json
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+JSON.parse(require('fs').readFileSync('/run/clack/entry.json','utf8')).entry.port+'/__healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/sidecarProxy/main.js"]

# OAuth relay (docs/oauth-relay.md): the relay and zod, nothing else from the app.
FROM node:22-alpine AS oauth-relay
WORKDIR /app
COPY --from=builder /app/dist/oauthRelay ./dist/oauthRelay
COPY --from=builder /app/node_modules/zod ./node_modules/zod
COPY --from=builder /app/package.json ./package.json
ARG BUILD_SHA=unknown
LABEL clack.build-sha=$BUILD_SHA
USER node
ENV PORT=8080
CMD ["node", "dist/oauthRelay/main.js"]

# Production stage — bases on the pinned tools image (system deps + corepack +
# github-mcp-server live there; see Dockerfile.tools). TOOLS_IMAGE is supplied by
# the deploy as the AR-qualified ref; it defaults to a bare tag for local builds.
FROM ${TOOLS_IMAGE}

WORKDIR /app

# Create the non-root user first so every later layer is written with its final owner: a
# recursive chown after the fact would store a second copy of each file it touches.
RUN addgroup -g 1001 -S nodejs && \
    adduser -S clack -u 1001 -G nodejs && \
    chown clack:nodejs /app

USER clack

# Install production dependencies only. The npm cache stays out of the layer, and so does the
# glibc build of the Claude Code binary: on Alpine the SDK runs the musl build.
COPY --chown=clack:nodejs package*.json ./
RUN npm ci --omit=dev --cache /tmp/npm-cache && \
    rm -rf /tmp/npm-cache \
        node_modules/@anthropic-ai/claude-agent-sdk-linux-x64 \
        node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64

# Copy built application from builder stage
COPY --chown=clack:nodejs --from=builder /app/dist ./dist

# Commit this image was built from (set by scripts/gce-deploy.sh); the deploy
# compares it with HEAD before replacing a running container.
ARG BUILD_SHA=unknown
LABEL clack.build-sha=$BUILD_SHA

# Copy example configs for reference
COPY --chown=clack:nodejs data/config.example.json ./data/
COPY --chown=clack:nodejs data/mcp.example.json ./data/
COPY --chown=clack:nodejs examples/auth/slack.example.json ./examples/auth/
COPY --chown=clack:nodejs examples/auth/.env.example ./examples/auth/
COPY --chown=clack:nodejs examples/auth/github.example.json ./examples/auth/

# Copy default configuration (instruction templates)
COPY --chown=clack:nodejs data/default_configuration/ ./data/default_configuration/

# Create data directories and the credentials directory (mounted separately from
# /app/data at CLACK_SECURE_DIR)
RUN mkdir -p data/repositories data/sessions data/configuration secure && \
    chmod 700 secure

# Set HOME for Claude Code
ENV HOME=/home/clack
# Credentials directory (auth/ and secrets/); mount it here, outside /app/data
ENV CLACK_SECURE_DIR=/app/secure
# Store Claude Code sessions inside /app/data so they survive container restarts
ENV CLAUDE_CONFIG_DIR=/app/data/.claude
# Persist npm/npx cache in /app/data so MCP packages survive container rebuilds
ENV npm_config_cache=/app/data/.npm

# Configure git for the clack user (needed by Claude Code for push operations)
RUN git config --global user.name "Clack" && \
    git config --global user.email "clack[bot]@users.noreply.github.com" && \
    git config --global safe.directory '*'

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
    CMD node -e "console.log('ok')" || exit 1

# Start the application
CMD ["node", "dist/index.js"]
