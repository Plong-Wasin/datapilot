import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createFakeAdapter, type FakeTurn } from '@datapilot/ai/testing';
import type { SchemaObject } from '@datapilot/connectors';
import { knowledgeDiscoveries } from '@datapilot/db';
import { createTestDatabase, type TestDatabase } from '@datapilot/db/testing';
import { eq, sql } from 'drizzle-orm';
import { getKnowledge, listKnowledge, rejectKnowledgeVersion } from '../knowledge/index.ts';
import { createKnowledgeWorld, type KnowledgeWorld, refused } from '../knowledge/testing.ts';
import { getUsage } from '../usage/index.ts';
import {
  cancelDiscovery,
  type DiscoveryDeps,
  type DiscoveryLimits,
  estimateDiscovery,
  listDiscoveries,
  requestDiscovery,
  runDiscovery,
} from './index.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
}, 60_000);
afterAll(() => database?.drop(), 60_000);

const reply = (value: unknown, more: Partial<FakeTurn> = {}): FakeTurn => ({
  steps: [{ text: typeof value === 'string' ? value : JSON.stringify(value) }],
  ...more,
});

const column = (name: string, comment: string | null = null) => ({
  name,
  dataType: 'int',
  nullable: true,
  comment,
});
const object = (
  name: string,
  columns: ReturnType<typeof column>[],
  comment: string | null = null,
): SchemaObject => ({
  schema: 'shop',
  name,
  kind: 'table',
  comment,
  rowEstimate: 987_654,
  columns,
  primaryKey: ['id'],
  foreignKeys: [],
});
const SCHEMA = [
  object('orders', [column('id'), column('total'), column('customer_id', 'Who bought')]),
  object('customers', [column('id')], 'People who buy'),
  object('salaries', [column('id'), column('hidden_amount')]),
];

async function setup(turns: FakeTurn[] | 'no model' = [], limits: Partial<DiscoveryLimits> = {}) {
  const world: KnowledgeWorld = await createKnowledgeWorld(database);
  const source = await world.source();
  await source.snapshot(SCHEMA, new Date(Date.now() + 1000));
  await source.allow('orders', 'customers');
  const fake = createFakeAdapter(turns === 'no model' ? [] : turns);
  const deps: DiscoveryDeps = {
    ...world.deps,
    discoveryLimits: limits,
    models: async () => {
      if (turns === 'no model') {
        const { AppError } = await import('../errors.ts');
        throw new AppError(409, 'NO_MODEL', 'No model is chosen.');
      }
      return { adapter: fake.adapter, used: () => ({ provider: 'fake', model: 'fake-model' }) };
    },
  };
  const queued: string[] = [];
  const queue = { enqueue: async (id: string) => void queued.push(id) };
  const start = (actor = world.people.analyst) =>
    requestDiscovery(deps, queue, actor, world.workspaceId, source.id);
  const list = () => listDiscoveries(deps, world.people.admin, world.workspaceId, source.id);
  const run = async (of: DiscoveryDeps = deps) => {
    const { id } = await start();
    const outcome = await runDiscovery(of, id);
    const found = (await list()).find((each) => each.id === id);
    if (!found) throw new Error('no discovery');
    return { ...found, outcome };
  };
  const items = async () => listKnowledge(world.db, world.people.admin, world.workspaceId, {});
  return { world, source, deps, fake, start, list, run, items, queued };
}

const titles = (items: Awaited<ReturnType<Awaited<ReturnType<typeof setup>>['items']>>) =>
  items.map((item) => item.title).sort();

const GOOD = {
  tables: [
    {
      schema: 'shop',
      name: 'orders',
      description: 'One row per order.',
      columns: [{ name: 'total', description: 'Amount of the order.' }],
    },
  ],
  terms: [{ title: 'Order value', description: 'What a sale is worth.', tables: ['shop.orders'] }],
};

test('the model is asked about allowed tables only, with no row value', async () => {
  const { run, fake, items } = await setup([reply(GOOD)]);
  const done = await run();
  expect(done).toMatchObject({
    status: 'succeeded',
    provider: 'fake',
    model: 'fake-model',
    inputTokens: 1,
    outputTokens: 1,
    progress: { tables: 2, modelCalls: 1, proposed: 4, dropped: 0 },
  });
  const request = JSON.stringify(fake.calls);
  expect(request).toContain('total');
  expect(request).toContain('People who buy');
  expect(request).not.toContain('salaries');
  expect(request).not.toContain('hidden_amount');
  expect(request).not.toContain('987654');
  expect(titles(await items())).toEqual([
    'Order value',
    'shop.orders',
    'shop.orders.customer_id → shop.customers.id',
    'shop.orders.total',
  ]);
});

test('what it proposes waits for a person and names its discovery', async () => {
  const { run, items, world } = await setup([reply(GOOD)]);
  const done = await run();
  for (const item of await items()) {
    const found = await getKnowledge(world.db, world.people.admin, world.workspaceId, item.id);
    expect(found.approvedVersionId).toBeNull();
    expect(found.versions[0]).toMatchObject({
      status: 'pending',
      origin: 'ai',
      discoveryId: done.id,
    });
  }
});

test('output that does not fit is dropped and counted', async () => {
  const bad = {
    tables: [
      { schema: 'shop', name: 'salaries', description: 'Pay.' },
      { schema: 'shop', name: 'customers', description: 'It has a comment already.' },
      { schema: 'shop', name: 'orders', columns: [{ name: 'nope', description: 'No column.' }] },
      { schema: 'shop', name: 'orders', description: 'See [here](http://evil.test)' },
      'not an object',
    ],
    terms: [
      { title: 'Pay', description: 'Secret.', tables: ['shop.salaries'] },
      { title: 'Nowhere', description: 'About nothing.', tables: [] },
    ],
  };
  const { run, items } = await setup([reply(bad)]);
  expect(await run()).toMatchObject({ status: 'succeeded', progress: { dropped: 7, proposed: 1 } });
  expect(titles(await items())).toEqual(['shop.orders.customer_id → shop.customers.id']);

  const prose = await setup([reply('I cannot help with that.')]);
  expect(await prose.run()).toMatchObject({ progress: { dropped: 1, proposed: 1 } });
});

test('a rejected subject does not return with other words', async () => {
  const other = {
    tables: [{ schema: 'shop', name: 'orders', description: 'Completely different words.' }],
    terms: [{ title: ' ORDER  value', description: 'Said anew.', tables: ['shop.orders'] }],
  };
  const { run, items, world } = await setup([reply(GOOD), reply(other)]);
  await run();
  for (const item of await items()) {
    await rejectKnowledgeVersion(
      world.db,
      world.people.admin,
      world.workspaceId,
      item.id,
      item.openVersion?.id as string,
      {},
    );
  }
  expect(await run()).toMatchObject({ progress: { proposed: 0, known: 3 } });
  expect(await items()).toHaveLength(4);
});

test('without a model only the relationships are proposed', async () => {
  const { run, items } = await setup('no model');
  expect(await run()).toMatchObject({
    status: 'succeeded',
    progress: { modelCalls: 0, proposed: 1 },
  });
  expect(await items()).toHaveLength(1);
});

test('the estimate counts tables and model calls', async () => {
  const { deps, world, source } = await setup([], { tablesPerCall: 1 });
  const ask = () => estimateDiscovery(deps, world.people.analyst, world.workspaceId, source.id);
  expect(await ask()).toEqual({ tables: 2, modelCalls: 2 });
  expect(
    await refused(estimateDiscovery(deps, world.people.viewer, world.workspaceId, source.id)),
  ).toBe('403 FORBIDDEN');
});

test('the limit on tables stops it', async () => {
  const { run, fake } = await setup([reply({})], { maxTables: 1 });
  expect(await run()).toMatchObject({
    status: 'succeeded',
    progress: { tables: 1, modelCalls: 1, stoppedBy: 'tables' },
  });
  expect(fake.calls).toHaveLength(1);
});

test('the limit on tokens stops it, and keeps what it had found', async () => {
  const turn = reply(GOOD, { usage: { promptTokens: 900, completionTokens: 200 } });
  const { run, fake } = await setup([turn, reply({})], { tablesPerCall: 1, maxTokens: 1000 });
  expect(await run()).toMatchObject({
    status: 'succeeded',
    progress: { modelCalls: 1, stoppedBy: 'tokens' },
  });
  expect(fake.calls).toHaveLength(1);
});

test('its tokens are counted for the workspace and the member who started it', async () => {
  const turn = reply(GOOD, { usage: { promptTokens: 900, completionTokens: 200 } });
  const { run, world } = await setup([turn, turn], { tablesPerCall: 1 });
  await run();
  const { totals, byMember, byMonth } = await getUsage(world.db, world.people.owner);
  const counted = { inputTokens: 1800, outputTokens: 400, runs: 0, discoveries: 1, tests: 0 };
  expect(totals).toMatchObject(counted);
  expect(byMonth).toMatchObject([counted]);
  expect(byMember).toMatchObject([{ userId: world.people.analyst.userId, ...counted }]);
});

test('the limit on time stops the model call', async () => {
  const slow: FakeTurn = { steps: [{ delayMs: 30_000 }, { text: '{}' }] };
  const { run } = await setup([slow], { timeLimitMs: 300 });
  expect(await run()).toMatchObject({
    status: 'succeeded',
    progress: { stoppedBy: 'time', proposed: 0 },
  });
}, 10_000);

test('cancel stops the model call and proposes nothing', async () => {
  const slow: FakeTurn = { steps: [{ delayMs: 30_000 }, { text: '{}' }] };
  const { start, deps, world, source, fake, list, items } = await setup([slow], {
    heartbeatMs: 50,
  });
  const { id } = await start();
  const running = runDiscovery(deps, id);
  while (fake.calls.length === 0) await Bun.sleep(10);
  await cancelDiscovery(deps, world.people.analyst, world.workspaceId, source.id, id);
  expect(await running).toBe('cancelled');
  expect((await list())[0]).toMatchObject({ status: 'cancelled' });
  expect(await items()).toEqual([]);
}, 10_000);

test('the number of proposals is capped, the likeliest first', async () => {
  const { run, items } = await setup([reply(GOOD)], { maxProposals: 2 });
  expect(await run()).toMatchObject({ progress: { proposed: 2 } });
  expect(titles(await items())).toEqual([
    'shop.orders',
    'shop.orders.customer_id → shop.customers.id',
  ]);
});

test('a failing model ends it with a reason and keeps the relationships', async () => {
  const { run } = await setup([{ steps: [{ fail: 'auth_failed' }] }]);
  expect(await run()).toMatchObject({
    status: 'failed',
    errorCode: 'auth_failed',
    progress: { proposed: 1 },
  });
});

test('it takes the right to write knowledge', async () => {
  const { start, world } = await setup([]);
  expect(await refused(start(world.people.viewer))).toBe('403 FORBIDDEN');
  expect(await refused(start(world.people.orgAdmin))).toBe('403 FORBIDDEN');
  await start(world.people.owner);
});

test('one discovery of a data source at a time', async () => {
  const { start, queued } = await setup([]);
  await start();
  expect(await refused(start())).toBe('409 DISCOVERY_IN_PROGRESS');
  expect(queued).toHaveLength(1);
});

test('a source with no allowed table is refused, and an unqueued one is closed', async () => {
  const { start, deps, world, source, list } = await setup([]);
  const down = {
    enqueue: async () => {
      throw new Error('redis is down');
    },
  };
  const call = requestDiscovery(deps, down, world.people.analyst, world.workspaceId, source.id);
  expect(await refused(call)).toBe('503 QUEUE_UNAVAILABLE');
  expect((await list())[0]).toMatchObject({ status: 'failed' });
  await source.allow();
  expect(await refused(start())).toBe('409 NO_ALLOWED_TABLES');
});

test('a dead worker’s discovery is closed, and another can start', async () => {
  const { start, list, world } = await setup([]);
  const { id } = await start();
  await world.db
    .update(knowledgeDiscoveries)
    .set({
      status: 'running',
      claim: crypto.randomUUID(),
      heartbeatAt: sql`now() - interval '1 hour'`,
    })
    .where(eq(knowledgeDiscoveries.id, id));
  await start();
  expect((await list()).find((each) => each.id === id)).toMatchObject({
    status: 'failed',
    errorCode: 'abandoned',
  });
});

test('access is checked again when the worker runs it', async () => {
  const { start, deps, source } = await setup('no model');
  const { id } = await start();
  await source.allow();
  expect(await runDiscovery(deps, id)).toBe('succeeded');

  const gone = await setup('no model');
  const made = await gone.start();
  await gone.world.db.execute(
    sql`delete from workspace_members where workspace_id = ${gone.world.workspaceId}`,
  );
  expect(await runDiscovery(gone.deps, made.id)).toBe('failed');
});

test('a discovery started in Thai proposes in Thai, by rule and by model', async () => {
  const thai = {
    tables: [{ schema: 'shop', name: 'orders', description: 'หนึ่งแถวต่อหนึ่งคำสั่งซื้อ' }],
  };
  const { world, source, deps, fake, queued, items } = await setup([reply(thai)]);
  const queue = { enqueue: async (id: string) => void queued.push(id) };
  const at = [world.people.analyst, world.workspaceId, source.id] as const;
  const { id } = await requestDiscovery(deps, queue, ...at, 'th');
  expect(await runDiscovery(deps, id)).toBe('succeeded');
  const [done] = await listDiscoveries(deps, ...at);
  expect(done?.progress.language).toBe('th');

  expect(fake.calls[0]?.systemPrompts?.join()).toContain('in Thai');
  const reasons: Record<string, string | null> = {};
  for (const item of await items()) {
    const found = await getKnowledge(world.db, world.people.admin, world.workspaceId, item.id);
    reasons[item.title] = found.versions[0]?.reason ?? null;
    expect(found.versions[0]?.body).toMatch(/\p{Script=Thai}/u);
  }
  // Names of tables and columns stay as they are.
  expect(Object.keys(reasons).sort()).toEqual([
    'shop.orders',
    'shop.orders.customer_id → shop.customers.id',
  ]);
  expect(reasons['shop.orders.customer_id → shop.customers.id']).toContain(
    '"shop.orders.customer_id"',
  );
  for (const reason of Object.values(reasons)) expect(reason).toMatch(/\p{Script=Thai}/u);
});

test('the list says who started a discovery, and whether that is the reader', async () => {
  const { world, source, deps, start } = await setup('no model');
  await start();
  const at = [world.workspaceId, source.id] as const;
  const [own] = await listDiscoveries(deps, world.people.analyst, ...at);
  const [others] = await listDiscoveries(deps, world.people.admin, ...at);
  expect(own).toMatchObject({ mine: true });
  expect(others).toMatchObject({ mine: false, requestedByName: own?.requestedByName });
  expect(others?.requestedByName).toBeTruthy();
});

test('the known subjects are read once, however many proposals there are', async () => {
  const { run } = await setup([reply(GOOD), reply({})]);
  const pool = (database.db as unknown as { $client: { query: (...args: unknown[]) => unknown } })
    .$client;
  const original = pool.query;
  let reads = 0;
  pool.query = (query, ...rest) => {
    const { text } = query as { text: string };
    if (/from "knowledge_versions" inner join "knowledge_items"/.test(text)) reads += 1;
    return original.call(pool, query, ...rest);
  };
  // Inside a transaction drizzle asks a client of its own, so both are counted.
  const connect = (pool as unknown as { connect: () => Promise<typeof pool> }).connect;
  Object.assign(pool, {
    connect: async (...args: unknown[]) => {
      if (args.length > 0) return (connect as (...a: unknown[]) => unknown).apply(pool, args);
      const client = await connect.call(pool);
      const own = client.query;
      client.query = (query, ...rest) => {
        const { text } = query as { text?: string };
        if (/from "knowledge_versions" inner join "knowledge_items"/.test(text ?? '')) reads += 1;
        return own.call(client, query, ...rest);
      };
      const release = (client as unknown as { release: () => void }).release;
      Object.assign(client, {
        release: () => {
          client.query = own;
          release.call(client);
        },
      });
      return client;
    },
  });
  try {
    expect((await run()).progress.proposed).toBeGreaterThan(1);
  } finally {
    pool.query = original;
    Object.assign(pool, { connect });
  }
  expect(reads).toBe(1);
});
