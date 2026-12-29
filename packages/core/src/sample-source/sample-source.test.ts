import { afterAll, beforeAll, expect, test } from 'bun:test';
import { dataSources } from '@datapilot/db';
import { eq } from 'drizzle-orm';
import { listAudit } from '../audit/index.ts';
import { listAllowedTables } from '../data-sources/index.ts';
import { createWorld } from '../data-sources/testing.ts';
import { runSync, type SyncQueue } from '../schema-sync/index.ts';
import { connectSample, sampleOffered } from './index.ts';

let world: Awaited<ReturnType<typeof createWorld>>;
let url: string;

beforeAll(async () => {
  world = await createWorld();
  const reader = await world.customer.reader();
  url = `postgres://${reader.user}:${reader.password}@${reader.host}:${reader.port}/${reader.database}?sslmode=disable`;
});
afterAll(() => world?.drop());

const worker = (deps: ReturnType<typeof world.deps>): SyncQueue => ({
  enqueue: async (id) => {
    void runSync(deps, id, { lastAttempt: true });
  },
});

test('saves, tests, syncs and allows every table of the sample, as any data source is', async () => {
  const at = await world.tenant();
  const deps = world.deps({}, { sample: url });
  const done = await connectSample(deps, worker(deps), at.admin, at.workspaceId);

  expect(done.ready).toBe(true);
  const [saved] = await deps.db.select().from(dataSources).where(eq(dataSources.id, done.id));
  expect(saved).toMatchObject({
    status: 'ready',
    modelSharing: 'schema_and_results',
    tls: 'off',
    sample: true,
  });
  expect(saved?.passwordCiphertext).not.toContain('Reader_pass1');
  const tables = await listAllowedTables(deps.db, at.admin, at.workspaceId, done.id);
  expect(tables.map((each) => each.name).sort()).toEqual(['big_orders', 'customers', 'orders']);
  expect(JSON.stringify(done)).not.toContain('Reader_pass1');
  const audit = JSON.stringify(await listAudit(deps.db, at.admin, at.workspaceId));
  expect(audit).toContain('data_source.created');
  expect(audit).not.toContain('Reader_pass1');
});

test('needs the permission to manage data sources', async () => {
  const at = await world.tenant();
  const deps = world.deps({}, { sample: url });
  await expect(connectSample(deps, worker(deps), at.analyst, at.workspaceId)).rejects.toMatchObject(
    { code: 'FORBIDDEN' },
  );
  await expect(sampleOffered(deps, at.analyst, at.workspaceId)).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
});

test('does not exist when no sample is set', async () => {
  const at = await world.tenant();
  const deps = world.deps();
  await expect(sampleOffered(deps, at.admin, at.workspaceId)).rejects.toMatchObject({
    status: 404,
  });
  await expect(connectSample(deps, worker(deps), at.admin, at.workspaceId)).rejects.toMatchObject({
    status: 404,
  });
});

test('the same network policy applies, and an unfinished sample is left to the setup', async () => {
  const at = await world.tenant();
  const deps = world.deps({}, { sample: url, network: async () => ({ allow: [] }) });
  const done = await connectSample(deps, worker(deps), at.admin, at.workspaceId);
  expect(done.ready).toBe(false);
  const [saved] = await deps.db.select().from(dataSources).where(eq(dataSources.id, done.id));
  expect(saved).toMatchObject({ status: 'failed', testCode: 'address_refused' });
});
