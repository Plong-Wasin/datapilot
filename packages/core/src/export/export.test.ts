import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { Actor } from '../access/access.ts';
import { saveReport } from '../reports/index.ts';
import { CUSTOMERS, createReportWorld, ORDERS } from '../reports/testing.ts';
import { exportQueryResult, exportReportResult } from './index.ts';

let world: Awaited<ReturnType<typeof createReportWorld>>;
beforeAll(async () => {
  world = await createReportWorld();
}, 60_000);
afterAll(() => world?.drop(), 60_000);

const outcome = (work: Promise<unknown>) =>
  work.then(
    () => 'ok',
    (error: { status?: number }) => error.status ?? error,
  );

test('a query result is exported by whoever may read it now, and audited (D-5)', async () => {
  const at = await world.place();
  const people = await world.everyone(at);
  const { resultIds } = await at.answer([ORDERS]);
  const id = resultIds[0] ?? '';
  const found: Record<string, unknown> = {};
  for (const [role, actor] of Object.entries(people)) {
    found[role] = await outcome(exportQueryResult(at.deps.db, actor, at.workspaceId, id));
  }
  // A result is its actor's alone (Q9).
  expect(found).toEqual({
    owner: 404,
    organizationAdmin: 403,
    admin: 404,
    analyst: 'ok',
    viewer: 403,
    otherWorkspace: 404,
    outsider: 404,
  });
  expect(await world.audited(id)).toEqual([['query_result.exported', at.analyst.userId]]);
  const file = await exportQueryResult(at.deps.db, at.analyst, at.workspaceId, id);
  expect(file.filename).toBe(`result-${id.slice(0, 8)}.csv`);
  // A decimal too long for a float, as the database holds it.
  expect(file.content).toContain('9007199254740993,12345678901234567890.1234,2024-03-01');
});

test('a report’s result is exported by everyone with a role, and audited (D-5)', async () => {
  const at = await world.place();
  const people = await world.everyone(at);
  const { runId, resultIds } = await at.answer([CUSTOMERS, ORDERS]);
  const { id } = await saveReport(at.deps.db, at.analyst, at.workspaceId, {
    runId,
    title: 'ลูกค้า',
  });
  const first = resultIds[0] ?? '';
  const save = (actor: Actor) => exportReportResult(at.deps.db, actor, at.workspaceId, id, first);
  const found: Record<string, unknown> = {};
  for (const [role, actor] of Object.entries(people)) found[role] = await outcome(save(actor));
  expect(found).toEqual({
    owner: 'ok',
    organizationAdmin: 403,
    admin: 'ok',
    analyst: 'ok',
    viewer: 'ok',
    otherWorkspace: 404,
    outsider: 404,
  });
  expect((await world.audited(id)).slice(1).map(([action]) => action)).toEqual(
    Array(4).fill('report.exported'),
  );
  expect(await save(at.viewer)).toEqual({
    filename: 'ลูกค้า 1.csv',
    content: '\uFEFFid,name\r\n1,Ann\r\n2,Bo\r\n',
  });
});

test('a result cut at the row limit says so in its file’s name (D-5)', async () => {
  const at = await world.place({ maxRows: 1 });
  const { resultIds } = await at.answer([CUSTOMERS]);
  const id = resultIds[0] ?? '';
  const file = await exportQueryResult(at.deps.db, at.analyst, at.workspaceId, id);
  expect(file.filename).toBe(`result-${id.slice(0, 8)}-first-1-rows.csv`);
});
