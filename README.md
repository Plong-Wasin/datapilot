# DataPilot

An analytics workspace where people ask questions about their own databases in natural language, and answers rest on business knowledge that people approve. The words used here are defined in [GLOSSARY.md](GLOSSARY.md), and the main decisions are in [docs/adr/](docs/adr/).

## Requirements

- [Bun](https://bun.sh) 1.4.2
- Docker with Compose

## Setup

```sh
cp .env.example .env
docker compose up -d --wait      # PostgreSQL and Redis, on 127.0.0.1 only
bun install
bun run db:migrate
```

If a port is taken, change `POSTGRES_PORT`, `REDIS_PORT` or `MSSQL_PORT` in `.env`, and the URLs that use it.

## Run

```sh
(cd apps/api && bun run dev)     # http://localhost:3000/health
(cd apps/worker && bun run dev)
(cd apps/web && bun run dev)     # http://localhost:3001
```

After `bun run build`, `bun run start` in the same folders runs the built apps. The API and the worker read their variables from the environment. With `NODE_ENV=production` they refuse to start while a secret is missing or still a placeholder.

## Checks

```sh
bun run lint
bun run typecheck
bun run test                     # needs PostgreSQL and Redis running; see docs/agents/testing.md
bun run build
docker compose config -q
```

SQL Server is only for tests: `docker compose --profile test up -d --wait`.

## Layout

| Path                  | Holds                                                              |
| --------------------- | ------------------------------------------------------------------ |
| `apps/api`            | Elysia HTTP API                                                    |
| `apps/worker`         | BullMQ workers                                                     |
| `apps/web`            | TanStack Start web app                                             |
| `packages/contracts`  | Zod schemas and enums shared by the apps, including env validation |
| `packages/core`       | Domain modules, logger and errors                                  |
| `packages/db`         | Database client, Drizzle migrations, test harness                  |
| `packages/connectors` | Connectors and SQL guard                                           |
| `packages/ai`         | Model provider adapters                                            |
