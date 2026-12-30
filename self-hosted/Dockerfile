ARG NODE=node:24.16.0-bookworm-slim@sha256:2c87ef9bd3c6a3bd4b472b4bec2ce9d16354b0c574f736c476489d09f560a203
FROM --platform=$BUILDPLATFORM ${NODE} AS build
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches/ patches/
COPY packages/ packages/
COPY apps/sync-server/ apps/sync-server/
RUN corepack enable && pnpm --filter @memry/sync-server... install --frozen-lockfile --ignore-scripts \
    && pnpm --filter @memry/sync-server build:standalone

FROM ${NODE}
RUN apt-get update && apt-get install -y --no-install-recommends qrencode \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o node -g node -m 0700 /var/lib/memry-sync
WORKDIR /opt/memry
COPY --from=build /src/apps/sync-server/dist/standalone.mjs dist/
COPY apps/sync-server/migrations/*.sql migrations/
COPY apps/sync-server/bin/memry-sync bin/
ENV NODE_ENV=production PATH="/opt/memry/bin:${PATH}" \
    MEMRY_SYNC_DATA_DIR=/var/lib/memry-sync MEMRY_SYNC_LISTEN=0.0.0.0
USER node
EXPOSE 8080
ENTRYPOINT ["memry-sync"]
