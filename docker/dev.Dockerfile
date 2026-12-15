# Development image (SPEC 8.1): toolchain only. The source is bind-mounted and node_modules
# live in named volumes, so the same `docker compose up` works on macOS and Windows/WSL2.
# The release image (Phase 5) is a separate multi-stage Dockerfile.
FROM node:26-bookworm-slim

# Compilers for native modules, which are always built from source (SPEC D2).
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

# pnpm is installed globally at the version pinned in package.json (no corepack).
COPY package.json /tmp/package.json
RUN npm install -g "pnpm@$(node -p "require('/tmp/package.json').packageManager.split('@')[1]")" \
 && rm /tmp/package.json

WORKDIR /app
