# One file for the API, the worker and the web server. The T-SQL parser has its own in apps/sql-parser.
# No build argument and no layer holds a secret: every secret arrives at run time.

FROM oven/bun:1.4.2-alpine AS manifests
WORKDIR /app
COPY package.json bun.lock bunfig.toml ./
COPY patches ./patches
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/ai/package.json packages/ai/
COPY packages/answer-ui/package.json packages/answer-ui/
COPY packages/connectors/package.json packages/connectors/
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/

FROM manifests AS build
RUN bun install --frozen-lockfile
COPY tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
RUN bun run build

FROM manifests AS server-modules
RUN bun install --frozen-lockfile --production --filter @datapilot/api --filter @datapilot/worker

FROM manifests AS web-modules
RUN bun install --frozen-lockfile --production --filter @datapilot/web

# The API, the worker and the migration. The bundles import the workspace packages from source.
FROM oven/bun:1.4.2-alpine AS server
ENV NODE_ENV=production
WORKDIR /app
COPY --from=server-modules /app ./
COPY tsconfig.base.json ./
COPY packages ./packages

FROM server AS api
COPY --from=build /app/apps/api/dist apps/api/dist
USER bun
EXPOSE 3000
CMD ["bun", "apps/api/dist/index.js"]

FROM server AS worker
COPY --from=build /app/apps/worker/dist apps/worker/dist
COPY docker/worker-health.ts apps/worker/health.ts
USER bun
CMD ["bun", "apps/worker/dist/index.js"]

FROM oven/bun:1.4.2-alpine AS web
ENV NODE_ENV=production
WORKDIR /app
COPY --from=web-modules /app ./
COPY --from=build /app/apps/web/dist apps/web/dist
COPY apps/web/serve.ts apps/web/
COPY apps/web/src/server apps/web/src/server
USER bun
WORKDIR /app/apps/web
EXPOSE 3001
CMD ["bun", "serve.ts"]
