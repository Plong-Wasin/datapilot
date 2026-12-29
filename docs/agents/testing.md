# Testing

`bun run test` runs the suite in four processes (see `package.json`). Tests sit in `test/` beside the code they cover, or next to the file.

## Services

Tests use servers that are already running and never start containers.

| Variable              | Default (matches `compose.yaml`)                                  |
| --------------------- | ----------------------------------------------------------------- |
| `TEST_DATABASE_URL`   | `postgres://datapilot:datapilot-dev-only@127.0.0.1:5442/postgres` |
| `TEST_REDIS_URL`      | `redis://127.0.0.1:6389`                                          |
| `TEST_MSSQL_URL`      | `mssql://sa:Datapilot_Dev_Only1@127.0.0.1:14339`                  |
| `TEST_SQL_PARSER_URL` | `http://127.0.0.1:58080`                                          |

The T-SQL parser is not published by `compose.yaml`; `apps/sql-parser/README.md` shows how to run one for tests.

The database user needs `CREATEDB`. The SQL Server user needs `sysadmin`: the tests create
databases and logins. That server runs under the `test` profile of `compose.yaml`. Bun reads `.env` from the repo root.

## Database

```ts
import { createTestDatabase } from '@datapilot/db/testing';

beforeAll(async () => {
  database = await createTestDatabase(); // { db, pool, url, name, ping, drop }
});
afterAll(() => database?.drop());
```

Every call makes a new database from a migrated template, so test files never see each other's rows. The template is named after a hash of `packages/db/migrations`: a new migration makes a new one. Old templates (`datapilot_template_*`) stay on the server until you drop them.

## Redis

The server is shared. Give every test its own key or queue prefix: `unique('label')`.

## Factories

Add them in `packages/db/src/testing/`, one per table. Each test builds its own data.

## Rules

- Test behaviour through public interfaces.
- Never call a paid API. No test or CI job has a model API key.
- `packages/db/test/isolation-*.test.ts` run as a pair and need `--parallel`.

## Tests that hold on a slow machine

CI is slower than a laptop. Try a new component test on two cores: `taskset -c 0,1 bun run test`.

- Inside `waitFor`, compare to `true`, not elements: `expect(screen.queryByText(x) === null).toBe(true)`. A failed try prints the whole page, which takes seconds.
- Wait for the state you need, not for words that also stand there before it.
- A state that passes by itself (a reconnect, a spinner) has to be held by the test while it looks.
