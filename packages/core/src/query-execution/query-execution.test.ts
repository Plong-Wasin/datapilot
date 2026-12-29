import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createSqlServerFixture } from '@datapilot/connectors/testing/sqlserver';
import {
  createDb,
  dataSources,
  queryExecutions,
  queryResults,
  workspaceMembers,
} from '@datapilot/db';
import { eq, sql } from 'drizzle-orm';
import { loadActor } from '../access/load.ts';
import { createDataSource, requireDataSource, setAllowedTables } from '../data-sources/index.ts';
import { createWorld } from '../data-sources/testing.ts';
import { acquireSlot, executeQuery, listExecutions, readResult } from './index.ts';

let world: Awaited<ReturnType<typeof createWorld>>;
beforeAll(async () => {
  world = await createWorld();
}, 60_000);
afterAll(() => world?.drop(), 60_000);

const PAGE = { offset: 0, limit: 100 };
const SELECT = 'select id, name from shop.customers order by id';

async function setup(limits = {}) {
  const at = await world.tenant();
  const deps = world.deps(limits);
  const source = await world.source(deps, at);
  const run = (statement: string) =>
    executeQuery(deps, at.analyst, at.workspaceId, source.id, statement);
  return { at, deps, source, run };
}

test('refused, failed and successful executions are all recorded (Q8)', async () => {
  const { at, deps, source, run } = await setup();
  expect(await run(SELECT)).toMatchObject({ outcome: 'succeeded', rowCount: 2 });
  expect(await run('delete from shop.customers')).toMatchObject({
    outcome: 'refused',
    error: { code: 'not_select' },
  });
  expect(await run('select 1 / (id - id) from shop.customers')).toMatchObject({
    outcome: 'failed',
    error: { code: 'query_failed' },
  });
  const viewer = await at.person('viewer');
  await expect(executeQuery(deps, viewer, at.workspaceId, source.id, SELECT)).rejects.toMatchObject(
    { status: 403 },
  );

  const records = await listExecutions(deps, at.analyst, at.workspaceId, source.id);
  expect(records.map((r) => [r.outcome, r.errorCode, r.rowCount]).reverse()).toEqual([
    ['succeeded', null, 2],
    ['refused', 'not_select', null],
    ['failed', 'query_failed', null],
    ['refused', 'FORBIDDEN', null],
  ]);
  const first = records.at(-1);
  expect(first).toMatchObject({
    actorUserId: at.analyst.userId,
    sql: SELECT,
    tables: [{ schema: 'shop', name: 'customers' }],
  });
  expect(first?.durationMs).toBeGreaterThanOrEqual(0);
  await expect(listExecutions(deps, viewer, at.workspaceId, source.id)).rejects.toMatchObject({
    status: 403,
  });
});

test('an id written in capitals names the same workspace', async () => {
  const { at, deps, source } = await setup();
  const report = await executeQuery(
    deps,
    at.analyst,
    at.workspaceId.toUpperCase(),
    source.id.toUpperCase(),
    SELECT,
  );
  expect(report.outcome).toBe('succeeded');
});

test('an execution whose process died is closed with a reason, and a live one is not (Q8)', async () => {
  const { at, deps, source } = await setup();
  const record = {
    organizationId: at.analyst.organizationId,
    workspaceId: source.workspaceId,
    dataSourceId: source.id,
    actorUserId: at.analyst.userId,
    sql: SELECT,
  };
  await deps.db.insert(queryExecutions).values([
    { ...record, createdAt: new Date(Date.now() - 3_600_000) },
    { ...record, createdAt: new Date() },
  ]);
  const records = await listExecutions(deps, at.analyst, at.workspaceId, source.id);
  expect(records.map((r) => [r.outcome, r.errorCode])).toEqual([
    ['running', null],
    ['failed', 'abandoned'],
  ]);
});

test('a result is paged, belongs to its actor and expires while the record stays', async () => {
  const { at, deps, source, run } = await setup();
  const { resultId } = await run(SELECT);
  const read = (actor = at.analyst, page = PAGE) =>
    readResult(deps.db, actor, at.workspaceId, resultId ?? '', page);
  expect(await read(at.analyst, { offset: 1, limit: 1 })).toMatchObject({
    rows: [[2, 'Bo']],
    totalRows: 2,
  });
  await expect(read(at.admin)).rejects.toMatchObject({ status: 404 });

  const short = world.deps({ resultTtlMs: 1 });
  const expired = await executeQuery(short, at.analyst, at.workspaceId, source.id, SELECT);
  await Bun.sleep(20);
  await expect(
    readResult(deps.db, at.analyst, at.workspaceId, expired.resultId ?? '', PAGE),
  ).rejects.toMatchObject({ status: 404 });
  expect(
    await deps.db.select().from(queryExecutions).where(eq(queryExecutions.id, expired.executionId)),
  ).toMatchObject([{ outcome: 'succeeded' }]);
});

test('a result is unreadable after workspace access is removed (Q9)', async () => {
  const { at, deps, run } = await setup();
  const { resultId } = await run(SELECT);
  await deps.db.delete(workspaceMembers).where(eq(workspaceMembers.memberId, at.analyst.memberId));
  const now = await loadActor(deps.db, at.analyst.userId, at.organization.id);
  await expect(
    readResult(deps.db, now, at.workspaceId, resultId ?? '', PAGE),
  ).rejects.toMatchObject({ status: 404 });
});

test('a result is unreadable once one of its tables is no longer allowed (Q9)', async () => {
  const { at, deps, source, run } = await setup();
  const { resultId } = await run(
    'select c.name from shop.customers c join shop.orders o on o.customer_id = c.id',
  );
  const read = () => readResult(deps.db, at.analyst, at.workspaceId, resultId ?? '', PAGE);
  expect((await read()).rows).toHaveLength(1);
  await setAllowedTables(deps.db, at.admin, at.workspaceId, source.id, [
    { schema: 'shop', name: 'customers' },
  ]);
  await expect(read()).rejects.toMatchObject({ status: 404 });
});

test('the concurrency cap holds across two pools (Q7)', async () => {
  const { at, deps: of, source } = await setup();
  const stored = await requireDataSource(of.db, at.admin, at.workspaceId, source.id, 'query.run');
  const other = createDb(world.database.url, { max: 3 });
  try {
    const limits = { concurrency: 2, slotWaitMs: 0 };
    const first = world.deps(limits);
    const second = world.deps(limits, { db: other.db });
    const taken = await Promise.all(
      [first, second, first, second].map((of) => acquireSlot(of, stored)),
    );
    const held = taken.filter((release) => release !== undefined);
    expect(held).toHaveLength(2);

    expect(await executeQuery(second, at.analyst, at.workspaceId, source.id, SELECT)).toMatchObject(
      { outcome: 'refused', error: { code: 'busy' } },
    );
    await held[0]?.();
    // A query over the cap waits briefly for the next free slot.
    const waiting = world.deps({ concurrency: 1, slotWaitMs: 5000 }, { db: other.db });
    const queued = executeQuery(waiting, at.analyst, at.workspaceId, source.id, SELECT);
    await Bun.sleep(300);
    await held[1]?.();
    expect(await queued).toMatchObject({ outcome: 'succeeded' });
  } finally {
    await other.close();
  }
});

test('a slot nobody releases is freed (Q7)', async () => {
  const { at, deps: of, source } = await setup();
  const stored = await requireDataSource(of.db, at.admin, at.workspaceId, source.id, 'query.run');
  // The lease is the query timeout and a margin of ten seconds, so this leaves it at 100 ms.
  const deps = world.deps({ concurrency: 1, slotWaitMs: 0, queryTimeoutMs: -9900 });
  expect(await acquireSlot(deps, stored)).toBeDefined();
  expect(await acquireSlot(deps, stored)).toBeUndefined();
  await Bun.sleep(200);
  expect(await acquireSlot(deps, stored)).toBeDefined();
});

test('a SQL Server data source is checked in the T-SQL dialect and runs', async () => {
  const server = await createSqlServerFixture();
  try {
    const at = await world.tenant();
    const deps = world.deps(
      {},
      { parser: { url: process.env.TEST_SQL_PARSER_URL ?? 'http://127.0.0.1:58080' } },
    );
    const reader = await server.reader();
    const input = world.input(reader, { type: 'sqlserver', tls: 'unverified' });
    const source = await createDataSource(deps, at.admin, at.workspaceId, input);
    expect(await world.sync(deps, at, source.id)).toBe('succeeded');
    await setAllowedTables(deps.db, at.admin, at.workspaceId, source.id, [
      { schema: 'shop', name: 'customers' },
    ]);
    const run = await executeQuery(
      deps,
      at.analyst,
      at.workspaceId,
      source.id,
      'select top (1) [name] from shop.customers order by id',
    );
    expect(run).toMatchObject({ outcome: 'succeeded', rowCount: 1 });
    // Q10: without the parser nothing runs.
    const down = world.deps({}, { parser: { url: 'http://127.0.0.1:1', timeoutMs: 200 } });
    expect(
      await executeQuery(down, at.analyst, at.workspaceId, source.id, 'select 1'),
    ).toMatchObject({ outcome: 'refused', error: { code: 'parser_unavailable' } });
  } finally {
    await server.drop();
  }
}, 60_000);

test('no row is kept of a query that was running while the data source pointed elsewhere', async () => {
  const { at, deps, source } = await setup();
  const report = await executeQuery(deps, at.analyst, at.workspaceId, source.id, SELECT, {
    // Under way: the connection details were read before this.
    recorded: async () => {
      await deps.db
        .update(dataSources)
        .set({ repointedAt: sql`clock_timestamp()` })
        .where(eq(dataSources.id, source.id));
    },
  });
  expect(report).toMatchObject({
    outcome: 'failed',
    resultId: null,
    error: { code: 'repointed' },
  });
  const kept = await deps.db
    .select()
    .from(queryResults)
    .where(eq(queryResults.dataSourceId, source.id));
  expect(kept).toEqual([]);
});
