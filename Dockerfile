# Stage 1: Build the application
# Base image is a pinned Node 24 minor — bump this tag alongside .nvmrc when the Node 24 line updates
FROM node:24.2.0-alpine AS builder

WORKDIR /app

# Copy package files for dependency installation
COPY package*.json ./

# Install all dependencies including devDependencies and TypeScript
RUN npm ci && \
    npm install -g typescript@5.8.3

# Copy source code
COPY . .

# Build the TypeScript code
RUN npm run build

# Stage 2: Create the production image
FROM node:24.2.0-alpine

WORKDIR /app

# Copy package files from builder
COPY --from=builder /app/package*.json ./

# Install only production dependencies
RUN npm ci --only=production && \
    npm cache clean --force

# Copy built files from the builder stage
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/asset ./asset

# Silence dotenv logs to prevent JSON-RPC response corruption
ENV DOTENV_SILENCE=true

# Note: Environment variables can be provided at runtime
# and will take precedence over any .env file if present.
# Containers cannot open a browser login window, so set SNOWPASS_AUTH_TYPE to
# basic, token, or oauth (with its credentials) — the default browser-SSO
# mode needs a desktop.

# Set environment variables
ENV NODE_ENV=production

# Command to run the application
CMD ["node", "dist/index.js"]