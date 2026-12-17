# servicenow-mcp container image (unofficial; not affiliated with ServiceNow).
#
#   stdio (default):  docker run -i --rm -e SNC_BASE_URL=... -e SNC_USER=... -e SNC_PASS=... ghcr.io/yadav-prakhar/servicenow-mcp
#   streamable HTTP:  docker run --rm -p 127.0.0.1:3000:3000 -e SNC_MCP_TRANSPORT=http \
#                       -e SNC_MCP_HTTP_AUTH_TOKEN=<32+ random characters> -e SNC_BASE_URL=... ghcr.io/yadav-prakhar/servicenow-mcp
#
# The container has no browser, so the MCP Connector extension / companion sign-in does not
# work here: use basic, token or OAuth credentials (SNC_AUTH_TYPE=basic|token|oauth).
# The image is public on GHCR (linux/amd64 and linux/arm64); pulling needs no login.

ARG NODE_IMAGE=node:24-alpine

# ---- build: compile TypeScript with dev dependencies ----
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY .scripts ./.scripts
COPY src ./src
RUN npm run build

# ---- deps: production dependencies only ----
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
# No .npmrc here: the repo's include=dev would override --omit=dev.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force

# ---- runtime ----
FROM ${NODE_IMAGE}
ARG VERSION=0.0.0-dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="servicenow-mcp" \
      org.opencontainers.image.description="Unofficial MCP server for ServiceNow instances. Not affiliated with or endorsed by ServiceNow." \
      org.opencontainers.image.source="https://github.com/yadav-prakhar/servicenow-mcp" \
      org.opencontainers.image.url="https://github.com/yadav-prakhar/servicenow-mcp" \
      org.opencontainers.image.documentation="https://yadav-prakhar.github.io/servicenow-mcp/" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.authors="Prakhar Yadav" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      io.modelcontextprotocol.server.name="io.github.yadav-prakhar/servicenow-mcp"

ENV NODE_ENV=production \
    SNC_MCP_TRANSPORT=stdio \
    SNC_MCP_HTTP_HOST=0.0.0.0 \
    SNC_MCP_HTTP_PORT=3000

WORKDIR /app
# package.json sits next to dist/: the server reads its version from it at startup.
COPY --chown=root:root package.json LICENSE ./
COPY --from=deps --chown=root:root /app/node_modules ./node_modules
COPY --from=build --chown=root:root /app/dist ./dist

# Run as the image's unprivileged "node" user. The app files stay root-owned (read-only to
# the process); the audit log goes to /home/node/.local/state/servicenow-mcp.
USER node

# Only used when SNC_MCP_TRANSPORT=http. Binding 0.0.0.0 makes the server refuse to start
# unless SNC_MCP_HTTP_AUTH_TOKEN is set. /healthz is token-protected too, so there is no
# HEALTHCHECK here.
EXPOSE 3000

ENTRYPOINT ["node", "dist/index.js"]
