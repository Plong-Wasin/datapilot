import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import { DEFAULT_DATA_LIMITS, runSync } from '@datapilot/core';
import {
  createAgentRun,
  createConversation,
  createTestDatabase,
  type TestDatabase,
  unique,
} from '@datapilot/db/testing';
import { testApi } from './api.ts';

let database: TestDatabase;
let customer: Awaited<ReturnType<typeof createPostgresFixture>>;
let api: ReturnType<typeof testApi>;
let syncId = '';
beforeAll(async () => {
  database = await createTestDatabase();
  customer = await createPostgresFixture();
  api = testApi(database, {
    syncQueue: {
      enqueue: async (id) => {
        syncId = id;
      },
    },
  });
}, 60_000);
afterAll(async () => {
  await customer?.drop();
  await database?.drop();
}, 60_000);

test('an answer saved over HTTP downloads as a CSV file, until its table is closed (D-2, D-5)', async () => {
  const owner = await api.signUp();
  const { cookie } = owner;
  const json = async <T>(method: string, path: string, body?: unknown) => {
    const response = await api.send(method, path, { cookie, body });
    expect(response.status).toBe(200);
    return (await response.json()) as T;
  };
  const organization = await json<{ id: string }>('POST', '/api/organizations', {
    name: unique('org'),
  });
  const base = `/api/organizations/${organization.id}/workspaces`;
  const workspace = await json<{ id: string }>('POST', base, { name: 'Sales' });
  const ws = `${base}/${workspace.id}`;
  const { host, port, database: name, user, password } = await customer.reader();
  const source = await json<{ id: string }>('POST', `${ws}/data-sources`, {
    name: 'Shop',
    type: 'postgresql',
    host,
    port,
    database: name,
    user,
    password,
    tls: 'off',
    modelSharing: 'schema_only',
  });
  await json('POST', `${ws}/data-sources/${source.id}/syncs`);
  await runSync(
    {
      db: database.db,
      keyring: { currentId: '1', keys: new Map([['1', Buffer.alloc(32, 7)]]) },
      network: async () => ({ allow: ['127.0.0.1/32'] }),
      limits: DEFAULT_DATA_LIMITS,
    },
    syncId,
    { lastAttempt: true },
  );
  const allow = (tables: string[]) =>
    json('PUT', `${ws}/data-sources/${source.id}/allowed-tables`, {
      tables: tables.map((table) => ({ schema: 'shop', name: table })),
    });
  await allow(['customers']);
  const { resultId } = await json<{ resultId: string }>(
    'POST',
    `${ws}/data-sources/${source.id}/queries`,
    { sql: 'select name from shop.customers order by id' },
  );
  const conversation = await createConversation(database.db, {
    organizationId: organization.id,
    workspaceId: workspace.id,
    authorUserId: owner.userId,
  });
  const run = await createAgentRun(database.db, conversation, {
    status: 'completed',
    answer: `root = Stack([rows])\nrows = DataTable("${resultId}")`,
  });
  const report = await json<{ id: string }>('POST', `${ws}/reports`, {
    runId: run.id,
    title: "ลูกค้า (ทั้งหมด) 'ร้าน'",
  });

  const files = [
    `${ws}/query-results/${resultId}/csv`,
    `${ws}/reports/${report.id}/results/${resultId}/csv`,
  ];
  for (const path of files) {
    const response = await api.send('GET', path, { cookie });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(new TextDecoder().decode(bytes.slice(3))).toBe('name\r\nAnn\r\nBo\r\n');
  }
  const named = await api.send('GET', files[1] ?? '', { cookie });
  const disposition = named.headers.get('content-disposition') ?? '';
  expect(decodeURIComponent(disposition.split("filename*=UTF-8''")[1] ?? '')).toBe(
    "ลูกค้า (ทั้งหมด) 'ร้าน'.csv",
  );
  expect(disposition).toMatch(/^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''[\w%.-]+$/);

  await allow([]);
  for (const path of files) {
    expect((await api.send('GET', path, { cookie })).status).toBe(404);
  }
  const hidden = await json('GET', `${ws}/reports/${report.id}`);
  expect(hidden).toMatchObject({ hidden: 'table_not_allowed', program: null, results: [] });
});
