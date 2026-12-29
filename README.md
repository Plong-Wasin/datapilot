# DataPilot

An analytics workspace where people ask questions about their own databases in natural language, and answers rest on business knowledge that people approve. The words used here are defined in [GLOSSARY.md](GLOSSARY.md), and the main decisions are in [docs/adr/](docs/adr/).

## Requirements

- Docker with Compose
- [Bun](https://bun.sh) 1.4.2, for development

## Setup

With Docker only:

```sh
./docker/setup.sh                              # writes .env with generated secrets, once
docker compose --profile sample up --wait      # builds and starts everything
```

Open <http://localhost:3001> (use `localhost`, not `127.0.0.1`: sign-in is tied to that origin) and create an account. Published ports listen on 127.0.0.1 only. The sign-in cookie is marked secure, which Chromium accepts on `http://localhost`; for any other address, serve DataPilot over HTTPS and set `APP_URL`.

Behind a reverse proxy, also set `REVERSE_PROXY_ADDRESSES` to the address the web container sees it at (`10.213.77.1` for a proxy on this machine), and make the proxy add the visitor's address to `X-Forwarded-For` itself, in nginx `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. Without the header every visitor shares one sign-in limit; a proxy that passes on the visitor's own header lets them choose the address they are counted under.

`setup.sh` never overwrites an existing `.env`. An `.env` copied from `.env.example` holds placeholders, which the images refuse. Its passwords also stay in the database volumes, so `docker compose down -v` before writing a new one (this deletes all data).

### Sample data source

A shop with Thai and English products and 14 months of orders. In a workspace with no data source, or on the first step of "Connect a database", choose **Try with a sample shop**. It connects, syncs and allows every table in one click. Its data is made up, so its schema and result rows may reach a model provider.

The button shows when `SAMPLE_DATA_SOURCE_URL` is set, which `setup.sh` does. An `.env` written before that line existed needs it added by hand: `postgres://shop_reader:<SAMPLE_DB_PASSWORD>@sample-db:5432/shop?sslmode=disable`. To connect the sample by hand instead:

| Field    | Value                                      |
| -------- | ------------------------------------------ |
| Type     | PostgreSQL                                 |
| Host     | `sample-db`                                |
| Port     | `5432`                                     |
| Database | `shop`                                     |
| User     | `shop_reader` (read-only)                  |
| Password | `SAMPLE_DB_PASSWORD` in `.env`             |
| TLS      | off (it has no certificate and no way out) |

`.env` sets `COMPOSE_PROFILES=sample`, so plain `docker compose up` starts the sample too and `docker compose down -v` removes it. Delete that line and `SAMPLE_DATA_SOURCE_URL` to run without it.

### Data, restarts and private addresses

`docker compose down` and `up` keep the data. `docker compose down -v` removes all of it. Keep `.env`: saved data source passwords need its `ENCRYPTION_KEY`.

Data sources on private addresses are refused. To reach your own, list its address or range in `DATASOURCE_ALLOWED_ADDRESSES`; never a range that holds DataPilot's own PostgreSQL, Redis or parser. If a subnet or the port collides with yours, set `FRONTEND_SUBNET`, `FRONTEND_IP_RANGE`, `FRONTEND_GATEWAY`, `WEB_ADDRESS`, `SAMPLE_SUBNET`, `SAMPLE_IP_RANGE`, `SAMPLE_DB_ADDRESS` or `WEB_PORT`.

To check a running stack: `bun docker/smoke.ts` (creates a `smoke@datapilot.test` account, so use a throwaway stack; `--verify` after a restart) and `./docker/check-images.sh`.

## Development

```sh
./docker/setup.sh                              # or: cp .env.example .env
docker compose up -d --wait postgres redis     # PostgreSQL and Redis, on 127.0.0.1 only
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

SQL Server is only for tests: `docker compose --profile test up -d --wait mssql`.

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
