import { afterAll, beforeAll, expect, test } from 'bun:test';
import { schemaSyncs } from '@datapilot/db';
import { eq, sql } from 'drizzle-orm';
import { createDataSource, getSchema } from '../data-sources/index.ts';
import { createWorld } from '../data-sources/testing.ts';
import { listSyncs, requestSync, runSync } from './index.ts';

let world: Awaited<ReturnType<typeof createWorld>>;
beforeAll(async () => {
  world = await createWorld();
}, 60_000);
afterAll(() => world?.drop(), 60_000);

async function setup(password?: string) {
  const at = await world.tenant();
  const deps = world.deps();
  const reader = await world.customer.reader();
  const source = await createDataSource(
    deps,
    at.admin,
    at.workspaceId,
    world.input({ ...reader, password: password ?? reader.password }),
  );
  const queued: string[] = [];
  const queue = {
    enqueue: async (id: string) => {
      queued.push(id);
    },
  };
  const request = () => requestSync(deps, queue, at.admin, at.workspaceId, source.id);
  const list = () => listSyncs(deps, at.admin, at.workspaceId, source.id);
  return { at, deps, reader, source, queued, request, list };
}

test('a failed sync shows a time and a reason', async () => {
  const { deps, request, list } = await setup('wrong-password');
  const { id } = await request();
  expect(await runSync(deps, id, { lastAttempt: false })).toBe('failed');
  const [sync] = await list();
  expect(sync).toMatchObject({
    status: 'failed',
    errorCode: 'auth_failed',
    errorMessage: 'The database server refused the user name or password.',
  });
  expect(sync?.finishedAt).toBeInstanceOf(Date);
});

test('a second sync at the same time does not start', async () => {
  const { deps, queued, request } = await setup();
  const results = await Promise.allSettled([request(), request()]);
  expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(results.find((result) => result.status === 'rejected')).toMatchObject({
    reason: { code: 'SYNC_IN_PROGRESS' },
  });
  expect(queued).toHaveLength(1);

  // A redelivered job does not run beside the worker that holds the sync.
  const [id = ''] = queued;
  await deps.db
    .update(schemaSyncs)
    .set({ status: 'running', claim: crypto.randomUUID(), heartbeatAt: sql`now()` })
    .where(eq(schemaSyncs.id, id));
  expect(await runSync(deps, id, { lastAttempt: true })).toBe('busy');
});

test('a sync whose worker died is closed, and another can start', async () => {
  const { deps, request, list } = await setup();
  const { id } = await request();
  await deps.db
    .update(schemaSyncs)
    .set({ status: 'running', heartbeatAt: sql`now() - interval '5 minutes'` })
    .where(eq(schemaSyncs.id, id));
  await request();
  expect((await list()).map((sync) => [sync.status, sync.errorCode])).toEqual([
    ['queued', null],
    ['failed', 'abandoned'],
  ]);
});

test('a sync whose claim just expired stays open for its own job, which then finishes it', async () => {
  const { deps, request, list, queued } = await setup();
  const { id } = await request();
  await deps.db
    .update(schemaSyncs)
    .set({
      status: 'running',
      claim: crypto.randomUUID(),
      heartbeatAt: sql`now() - interval '90 seconds'`,
    })
    .where(eq(schemaSyncs.id, id));
  // The open screen reads the list meanwhile.
  expect((await list())[0]?.status).toBe('running');
  expect(await runSync(deps, queued[0] ?? '', { lastAttempt: false })).toBe('succeeded');
});

test('a failure that may pass is retried and keeps its reason', async () => {
  const { deps, request, list } = await setup();
  const { id } = await request();
  const unreachable = world.deps(
    {},
    {
      network: async () => {
        throw new Error('not now');
      },
    },
  );
  expect(await runSync(unreachable, id, { lastAttempt: false })).toBe('retry');
  expect(await list()).toMatchObject([{ status: 'queued', errorCode: 'internal' }]);
  expect(await runSync(deps, id, { lastAttempt: true })).toBe('succeeded');
  expect(await list()).toMatchObject([{ status: 'succeeded', errorCode: null }]);
});

test('a later sync stores a new snapshot and what changed', async () => {
  const { at, deps, reader, source, request } = await setup();
  await runSync(deps, (await request()).id, { lastAttempt: true });
  await world.customer.admin.query(`
    alter table shop.customers add column city text;
    create table shop.fresh (id int);
    grant select on shop.fresh to ${reader.user}`);
  await runSync(deps, (await request()).id, { lastAttempt: true });
  const schema = await getSchema(deps.db, at.admin, at.workspaceId, source.id);
  expect(schema?.difference).toMatchObject({
    added: [{ schema: 'shop', name: 'fresh' }],
    removed: [],
    changed: [{ schema: 'shop', name: 'customers', addedColumns: ['city'] }],
  });
  expect(schema?.tables.every((table) => !table.allowed)).toBe(true);
});
