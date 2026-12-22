# syntax=docker/dockerfile:1
# Coach Potato release image (SPEC §8, OPS-6): linux/amd64 + linux/arm64.
#
#   docker buildx build --platform linux/amd64 -t coachpotato:dev .
#
# Stages:
#   web      builds the web UI once, on the build machine's own platform (no emulation)
#   deps     installs production dependencies for the target platform and compiles
#            better-sqlite3 from source with the bundled prebuilt binaries deleted (SPEC D2)
#   runtime  slim Debian + Node, the app source (Node runs the TypeScript directly), no
#            compilers, no npm; drops root to PUID:PGID before Node starts

ARG NODE_IMAGE=node:26.15.0-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818

# ---------------------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS web
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install -g "pnpm@$(node -p "require('./package.json').packageManager.split('@')[1]")"
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/schema/package.json packages/schema/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm-store \
    pnpm install --frozen-lockfile --store-dir /pnpm-store --filter "@coachpotato/web..."
COPY tsconfig.base.json ./
COPY packages/core/src packages/core/src
COPY packages/schema/src packages/schema/src
COPY apps/web apps/web
RUN pnpm --filter @coachpotato/web exec vite build

# ---------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS deps
ARG TARGETPLATFORM
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install -g "pnpm@$(node -p "require('./package.json').packageManager.split('@')[1]")"
COPY apps/api/package.json apps/api/
COPY packages/core/package.json packages/core/
COPY packages/schema/package.json packages/schema/
RUN --mount=type=cache,id=pnpm-store-${TARGETPLATFORM},target=/pnpm-store \
    pnpm install --prod --frozen-lockfile --store-dir /pnpm-store --package-import-method=copy \
      --filter "@coachpotato/api..."
COPY scripts/build-native.mjs scripts/
# Compile from source, delete the bundled prebuilds, prove the compiled binary loads, then keep
# only the .node file (sources and object files aren't needed at runtime).
RUN node scripts/build-native.mjs --force --strip-prebuilds \
 && cd "$(dirname "$(node -p "require.resolve('better-sqlite3/package.json', {paths: ['apps/api']})")")" \
 && find build -mindepth 1 ! -path build/Release ! -path build/Release/better_sqlite3.node -delete \
 && rm -rf deps src \
 && test ! -e prebuilds \
 && ls -l build/Release
# Not needed at runtime: type declarations, source maps, docs, @types packages and ExcelJS's
# browser bundles. LICENSE/NOTICE files stay.
RUN find node_modules apps/api/node_modules packages/*/node_modules -type f \
      \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.map' \
         -o -iname 'readme*' -o -iname 'changelog*' -o -iname 'history.md' -o -name '*.md' \) \
      ! -iname 'license*' ! -iname 'notice*' -delete \
 && rm -rf node_modules/.pnpm/@types+* node_modules/.pnpm/exceljs@*/node_modules/exceljs/dist \
 && find node_modules/.pnpm -mindepth 4 -maxdepth 5 -type d \( -name test -o -name tests -o -name __tests__ \) -prune \
      -exec sh -c 'test -f "$1/../package.json" && rm -rf "$1"' _ {} \;

# ---------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
# No package manager or C headers in the runtime image.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/include \
      /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    CONFIG_DIR=/config \
    INBOX_DIR=/inbox \
    WEB_DIST=/app/apps/web/dist \
    TZ=America/Toronto \
    PUID=99 \
    PGID=100 \
    UMASK=022

WORKDIR /app
COPY --from=deps /app/package.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/api/package.json apps/api/
COPY --from=deps /app/apps/api/node_modules apps/api/node_modules
COPY --from=deps /app/packages/core/package.json packages/core/
COPY --from=deps /app/packages/core/node_modules packages/core/node_modules
COPY --from=deps /app/packages/schema/package.json packages/schema/
COPY --from=deps /app/packages/schema/node_modules packages/schema/node_modules
COPY packages/core/src packages/core/src
COPY packages/schema/src packages/schema/src
COPY apps/api/src apps/api/src
COPY apps/api/drizzle apps/api/drizzle
COPY --from=web /src/apps/web/dist apps/web/dist
COPY LICENSE THIRD_PARTY_NOTICES.md ./
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/coachpotato-entrypoint
COPY --chmod=755 docker/coachpotato.sh /usr/local/bin/coachpotato

# The native module must load in the final image too (catches a missing or foreign binary).
# /inbox is owned by the default PUID:PGID, so an unmounted /inbox (an anonymous volume copies
# this owner) is usable. A mounted share keeps its own owner; the entrypoint never chowns it.
RUN node -e "const D=require('/app/apps/api/node_modules/better-sqlite3');const d=new D(':memory:');console.log('SQLite',d.prepare('select sqlite_version() v').get().v);d.close()" \
 && mkdir -p /config /inbox \
 && chown 99:100 /inbox

VOLUME ["/config", "/inbox"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

# Build metadata, shown in the About dialog (GET /api/about). CI and the release workflow pass
# them; a local build keeps "dev" / "unknown", and the app then shows the package.json version
# as a dev build. Last in the stage, so a new commit doesn't invalidate the layers above.
ARG APP_VERSION=dev
ARG GIT_COMMIT=unknown
ARG BUILD_DATE=unknown
ENV APP_VERSION=${APP_VERSION} \
    GIT_COMMIT=${GIT_COMMIT} \
    BUILD_DATE=${BUILD_DATE}
LABEL org.opencontainers.image.title="Coach Potato" \
      org.opencontainers.image.description="Self-hosted Efergy E-Max energy analytics for Ontario (Hydro One / OEB)" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${APP_VERSION}" \
      org.opencontainers.image.revision="${GIT_COMMIT}" \
      org.opencontainers.image.created="${BUILD_DATE}"

# The entrypoint starts as root only to fix ownership of /config, then drops to PUID:PGID
# (Unraid's nobody:users by default); Node never runs as root. `--user` works too.
ENTRYPOINT ["coachpotato-entrypoint"]
CMD ["node", "/app/apps/api/src/main.ts"]
