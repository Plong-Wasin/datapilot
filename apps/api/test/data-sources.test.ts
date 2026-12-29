import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import { SCHEMA_SYNC_JOB_OPTIONS, type SchemaSyncJob } from '@datapilot/contracts';
import { createLogger, DEFAULT_DATA_LIMITS, runSync } from '@datapilot/core';
import { createTestDatabase, type TestDatabase, testRedisUrl, unique } from '@datapilot/db/testing';
import { Queue } from 'bullmq';
import { testApi } from './api.ts';

let database: TestDatabase;
let customer: Awaited<ReturnType<typeof createPostgresFixture>>;
const lines: string[] = [];
const prefix = unique('datapilot-test');
const queue = new Queue<SchemaSyncJob>('schema-sync', {
  connection: { url: testRedisUrl() },
  prefix,
});
let api: ReturnType<typeof testApi>;

beforeAll(async () => {
  database = await createTestDatabase();
  customer = await createPostgresFixture();
  api = testApi(database, {
    logger: createLogger({ level: 'debug', write: (line) => lines.push(line) }),
    syncQueue: {
      enqueue: async (syncId) => {
        await queue.add('schema-sync', { syncId }, SCHEMA_SYNC_JOB_OPTIONS);
      },
    },
  });
}, 60_000);
afterAll(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
  await customer?.drop();
  await database?.drop();
}, 60_000);

/** A signed-in owner with a workspace; `call` records every response body. */
async function setup(responses: string[] = []) {
  const { cookie } = await api.signUp();
  const call = async <T = Record<string, unknown>>(
    method: string,
    path: string,
    body?: unknown,
  ) => {
    const response = await api.send(method, path, { cookie, body });
    const text = await response.text();
    responses.push(text);
    return { status: response.status, body: JSON.parse(text) as T };
  };
  const organization = await call('POST', '/api/organizations', { name: unique('org') });
  const base = `/api/organizations/${organization.body.id}/workspaces`;
  const workspace = await call('POST', base, { name: 'Sales' });
  return { call, sources: `${base}/${workspace.body.id}/data-sources` };
}

test('no response, log line, job payload or stored row holds the password (D1)', async () => {
  const responses: string[] = [];
  const { call, sources } = await setup(responses);
  const password = 'Zq9-unmistakable-secret';
  const reader = await customer.reader();
  await customer.admin.query(`alter role ${reader.user} password '${password}'`);
  const input = { ...reader, password, type: 'postgresql', modelSharing: 'schema_only' };
  const name = 'Shop';

  const deps = {
    db: database.db,
    keyring: { currentId: '1', keys: new Map([['1', Buffer.alloc(32, 7)]]) },
    network: async () => ({ allow: ['127.0.0.1/32'] }),
    limits: DEFAULT_DATA_LIMITS,
  };
  const payloads: string[] = [];
  const work = async () => {
    const jobs = await queue.getJobs(['waiting']);
    for (const job of jobs) {
      payloads.push(JSON.stringify(job.data));
      expect(Object.keys(job.data)).toEqual(['syncId']);
      await runSync(deps, job.data.syncId, { lastAttempt: true });
      await job.remove();
    }
  };

  // Success, then failure: the server no longer accepts the saved password.
  const created = await call('POST', sources, { ...input, name });
  const one = `${sources}/${created.body.id}`;
  expect((await call('POST', `${sources}/test`, input)).body.ok).toBe(true);
  expect((await call('POST', `${one}/test`)).body.ok).toBe(true);
  await call('POST', `${one}/syncs`);
  await work();
  await call('PUT', `${one}/allowed-tables`, {
    tables: [{ schema: 'shop', name: 'customers' }],
  });
  const run = await call('POST', `${one}/queries`, { sql: 'select name from shop.customers' });
  expect(run.body.outcome).toBe('succeeded');
  await call('GET', `${sources.replace('data-sources', 'query-results')}/${run.body.resultId}`);

  await customer.admin.query(`alter role ${reader.user} password 'changed-meanwhile'`);
  expect((await call('POST', `${one}/test`)).body).toMatchObject({ code: 'auth_failed' });
  await call('POST', `${one}/syncs`);
  await work();
  expect((await call('POST', `${one}/queries`, { sql: 'select 1' })).body.outcome).toBe('failed');
  await call('POST', `${sources}/test`, { ...input, password: `${password}-wrong` });
  await call('POST', sources, { ...input, name, port: 'not a port' });
  await call('PATCH', one, { host: 'elsewhere.invalid' });
  for (const path of ['', '/syncs', '/schema', '/queries', '/allowed-tables']) {
    await call('GET', `${one}${path}`);
  }
  await call('GET', sources);

  const stored: string[] = [];
  const { rows: tables } = await database.pool.query<{ name: string }>(
    "select tablename as name from pg_tables where schemaname = 'public'",
  );
  for (const table of tables) {
    const { rows } = await database.pool.query(`select * from "${table.name}"`);
    stored.push(JSON.stringify(rows));
  }
  expect(payloads).toHaveLength(2);
  expect(stored.join()).toContain('auth_failed');
  for (const text of [...responses, ...lines, ...payloads, ...stored]) {
    expect(text).not.toContain(password);
  }
  expect(responses.join()).not.toContain('passwordCiphertext');
});

test('the person connecting must choose what may reach a model provider (D8)', async () => {
  const { call, sources } = await setup();
  const input = {
    name: 'Shop',
    type: 'postgresql',
    host: 'db.invalid',
    port: 5432,
    database: 'shop',
    user: 'reader',
    password: 'reader-password',
  };
  expect((await call('POST', sources, input)).status).toBe(422);
  expect((await call('POST', sources, { ...input, modelSharing: 'all' })).status).toBe(422);
  const created = await call('POST', sources, { ...input, modelSharing: 'schema_and_results' });
  expect(created.body).toMatchObject({ modelSharing: 'schema_and_results', tls: 'verify' });
  // A change of name keeps TLS and the choice as they were.
  const renamed = await call('PATCH', `${sources}/${created.body.id}`, { name: 'Renamed' });
  expect(renamed.body).toMatchObject({ modelSharing: 'schema_and_results', tls: 'verify' });
});

test('the sample endpoint answers 404 when no sample is set', async () => {
  const { call, sources } = await setup();
  for (const method of ['GET', 'POST']) {
    expect((await call(method, `${sources}/sample`)).status).toBe(404);
  }
});
