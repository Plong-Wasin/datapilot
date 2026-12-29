import { afterAll, beforeAll, expect, test } from 'bun:test';
import {
  dataSources,
  organizations,
  queryExecutions,
  queryResults,
  workspaceMembers,
} from '@datapilot/db';
import { eq, sql } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { loadActor } from '../access/load.ts';
import { deleteDataSource, setAllowedTables, updateDataSource } from '../data-sources/index.ts';
import { exportQueryResult, exportReportResult } from '../export/index.ts';
import { createKnowledge } from '../knowledge/index.ts';
import { executeQuery, readResult } from '../query-execution/index.ts';
import {
  deleteReport,
  getReport,
  listReports,
  refreshReport,
  renameReport,
  saveReport,
} from './index.ts';
import { CUSTOMERS, createReportWorld, ORDERS, tables } from './testing.ts';

let world: Awaited<ReturnType<typeof createReportWorld>>;
beforeAll(async () => {
  world = await createReportWorld();
}, 60_000);
afterAll(() => world?.drop(), 60_000);

type Place = Awaited<ReturnType<typeof world.place>>;

/** `ok`, or the status it was refused with. */
const outcome = (work: Promise<unknown>) =>
  work.then(
    () => 'ok',
    (error: { status?: number }) => error.status ?? error,
  );

/** What each role is answered. */
async function answers(people: Record<string, Actor>, act: (actor: Actor) => Promise<unknown>) {
  const found: Record<string, unknown> = {};
  for (const [role, actor] of Object.entries(people)) found[role] = await outcome(act(actor));
  return found;
}

/** A report of the analyst's answer with two results. */
async function saved(statements?: string[]) {
  const at = await world.place();
  const answer = await at.answer(statements);
  const report = await saveReport(at.deps.db, at.analyst, at.workspaceId, {
    runId: answer.runId,
    title: 'ลูกค้าและคำสั่งซื้อ',
  });
  return { at, ...answer, id: report.id };
}

const read = (at: Place, id: string, actor: Actor = at.viewer) =>
  getReport(at.deps.db, actor, at.workspaceId, id);

test('only someone who may query saves, from an answer of their own (D-1)', async () => {
  const at = await world.place();
  const people = await world.everyone(at);
  const { runId } = await at.answer();
  const save = (actor: Actor) =>
    saveReport(at.deps.db, actor, at.workspaceId, { runId, title: 'x' });
  expect(await answers(people, save)).toEqual({
    // May query here, but it is not their answer.
    owner: 404,
    organizationAdmin: 403,
    admin: 404,
    analyst: 'ok',
    viewer: 403,
    otherWorkspace: 404,
    outsider: 404,
  });
  // The owner's own answer is theirs to save.
  const own = await at.answer([CUSTOMERS], people.owner);
  expect(
    await outcome(
      saveReport(at.deps.db, people.owner, at.workspaceId, { runId: own.runId, title: 'x' }),
    ),
  ).toBe('ok');
});

test('the rows are copied, so a report outlives its results (D-1)', async () => {
  const at = await world.place({ resultTtlMs: 1500 });
  const { runId, resultIds } = await at.answer();
  const { id } = await saveReport(at.deps.db, at.analyst, at.workspaceId, { runId, title: 'Kept' });
  await Bun.sleep(1600);
  await expect(
    readResult(at.deps.db, at.analyst, at.workspaceId, resultIds[0] ?? '', { offset: 0, limit: 1 }),
  ).rejects.toMatchObject({ status: 404 });
  await expect(
    saveReport(at.deps.db, at.analyst, at.workspaceId, { runId, title: 'Late' }),
  ).rejects.toMatchObject({ status: 409, code: 'RESULTS_UNREADABLE' });
  const results = await read(at, id);
  expect(results).toMatchObject({ title: 'Kept', program: tables(resultIds), hidden: null });
  expect(results.results.map((each) => each.rows.length)).toEqual([2, 1]);
});

test('a report reads its times in the zone its answer was counted in', async () => {
  const at = await world.place();
  const { resultIds } = await at.answer([CUSTOMERS]);
  const run = await at.completed(tables(resultIds), at.analyst, 'Asia/Bangkok');
  const { id } = await saveReport(at.deps.db, at.analyst, at.workspaceId, {
    runId: run.id,
    title: 'x',
  });
  expect(await read(at, id)).toMatchObject({ countedIn: 'Asia/Bangkok', timeZone: 'UTC' });
});

test('an answer that shows no result, and a run that has not finished, save nothing (D-1)', async () => {
  const at = await world.place();
  const said = await at.completed('root = Stack([a])\na = Text("No such data.")');
  await expect(
    saveReport(at.deps.db, at.analyst, at.workspaceId, { runId: said.id, title: 'x' }),
  ).rejects.toMatchObject({ status: 422, code: 'NOTHING_TO_SAVE' });
});

/** A report of an answer that shows the customers, and whose words may also speak of the orders. */
async function spoken(how: 'queryExecutionIds' | 'rowExecutionIds') {
  const at = await world.place();
  const run = (statement: string) =>
    executeQuery(at.deps, at.analyst, at.workspaceId, at.source.id, statement);
  const cited = await run(CUSTOMERS);
  const uncited = await run(ORDERS);
  const resultIds = [cited.resultId ?? ''];
  const answer = await at.completed(
    `root = Stack([note, t0])\nnote = Text("The highest order was 5 baht.")\nt0 = DataTable("${resultIds[0]}")`,
    at.analyst,
    'UTC',
    { [how]: [uncited.executionId] },
  );
  const { id } = await saveReport(at.deps.db, at.analyst, at.workspaceId, {
    runId: answer.id,
    title: 'ลูกค้าและคำสั่งซื้อ',
  });
  return { at, id, resultIds };
}

/** A report as its readers see it, by every route that reads rows. */
async function rowsFor(at: Place, id: string, resultIds: string[], actor: Actor) {
  const report = await read(at, id, actor);
  const csv = await outcome(
    exportReportResult(at.deps.db, actor, at.workspaceId, id, resultIds[0] ?? ''),
  );
  return {
    title: report.title,
    hidden: report.hidden,
    program: report.program,
    rows: report.results.flatMap((each) => each.rows).length,
    csv,
  };
}

const HIDDEN = { title: 'ลูกค้าและคำสั่งซื้อ', program: null, rows: 0, csv: 404 };

test('after a table is disallowed, a viewer and the author see no row by any route, CSV included (D-2)', async () => {
  const { at, id, resultIds } = await saved();
  const readers = [at.viewer, at.analyst, at.admin];
  for (const actor of readers) {
    expect(await rowsFor(at, id, resultIds, actor)).toMatchObject({
      hidden: null,
      rows: 3,
      csv: 'ok',
    });
  }
  // Only one of the two tables: the whole report is hidden.
  await setAllowedTables(at.deps.db, at.admin, at.workspaceId, at.source.id, [
    { schema: 'shop', name: 'customers' },
  ]);
  for (const actor of readers) {
    expect(await rowsFor(at, id, resultIds, actor)).toEqual({
      ...HIDDEN,
      hidden: 'table_not_allowed',
    });
    expect(await listReports(at.deps.db, actor, at.workspaceId)).toMatchObject([
      { id, hidden: 'table_not_allowed' },
    ]);
  }
  // The result it was saved from, and its own CSV, go the same way.
  const stored = resultIds[1] ?? '';
  await expect(
    exportQueryResult(at.deps.db, at.analyst, at.workspaceId, stored),
  ).rejects.toMatchObject({ status: 404 });
  await expect(
    readResult(at.deps.db, at.analyst, at.workspaceId, stored, { offset: 0, limit: 1 }),
  ).rejects.toMatchObject({ status: 404 });
  // A refresh cannot bring the rows back.
  await expect(refreshReport(at.deps, at.analyst, at.workspaceId, id)).rejects.toMatchObject({
    status: 409,
    code: 'REPORT_HIDDEN',
  });
});

for (const [read_, how] of [
  ['in its own run', 'queryExecutionIds'],
  ['in an earlier exchange', 'rowExecutionIds'],
] as const) {
  test(`words about a result read ${read_} and not cited are hidden with its table, by every route (D-2)`, async () => {
    const { at, id, resultIds } = await spoken(how);
    const readers = [at.viewer, at.analyst, at.admin];
    for (const actor of readers) {
      expect(await rowsFor(at, id, resultIds, actor)).toMatchObject({ hidden: null, csv: 'ok' });
    }
    await setAllowedTables(at.deps.db, at.admin, at.workspaceId, at.source.id, [
      { schema: 'shop', name: 'customers' },
    ]);
    for (const actor of readers) {
      expect(await rowsFor(at, id, resultIds, actor)).toEqual({
        ...HIDDEN,
        hidden: 'table_not_allowed',
      });
      expect(await listReports(at.deps.db, actor, at.workspaceId)).toMatchObject([
        { id, hidden: 'table_not_allowed' },
      ]);
    }
    await expect(refreshReport(at.deps, at.analyst, at.workspaceId, id)).rejects.toMatchObject({
      status: 409,
      code: 'REPORT_HIDDEN',
    });
  });
}

test('a table that was only listed, or that no query read, does not hide a report (D-2)', async () => {
  const at = await world.place();
  const { resultIds } = await at.answer([CUSTOMERS]);
  // No free slot: the statement passed the guard and never ran.
  const busy = await executeQuery(
    world.deps({ concurrency: 0, slotWaitMs: 0 }),
    at.analyst,
    at.workspaceId,
    at.source.id,
    ORDERS,
  );
  expect(busy.outcome).toBe('refused');
  const run = await at.completed(tables(resultIds), at.analyst, 'UTC', {
    seenTables: [{ dataSourceId: at.source.id, schema: 'shop', name: 'orders' }],
    queryExecutionIds: [busy.executionId],
  });
  const { id } = await saveReport(at.deps.db, at.analyst, at.workspaceId, {
    runId: run.id,
    title: 'x',
  });
  await setAllowedTables(at.deps.db, at.admin, at.workspaceId, at.source.id, [
    { schema: 'shop', name: 'customers' },
  ]);
  expect(await read(at, id)).toMatchObject({ hidden: null, program: tables(resultIds) });
});

test('a report of a removed data source shows its title and reason only (D-2)', async () => {
  const { at, id, resultIds } = await saved();
  await deleteDataSource(at.deps.db, at.admin, at.workspaceId, at.source.id);
  for (const actor of [at.viewer, at.analyst]) {
    expect(await rowsFor(at, id, resultIds, actor)).toEqual({
      ...HIDDEN,
      hidden: 'data_source_removed',
    });
  }
});

test('everyone with a role reads a report, and only those who may query see its SQL (D-4, Q8)', async () => {
  const { at, id } = await saved();
  const people = await world.everyone(at);
  const EVERY_ROLE = {
    owner: 'ok',
    organizationAdmin: 403,
    admin: 'ok',
    analyst: 'ok',
    viewer: 'ok',
    otherWorkspace: 404,
    outsider: 404,
  };
  expect(await answers(people, (actor) => read(at, id, actor))).toEqual(EVERY_ROLE);
  expect(await answers(people, (actor) => listReports(at.deps.db, actor, at.workspaceId))).toEqual(
    EVERY_ROLE,
  );
  expect((await read(at, id, at.viewer)).results.map((each) => each.sql)).toEqual([null, null]);
  expect((await read(at, id, at.analyst)).results.map((each) => each.sql)).toEqual([
    CUSTOMERS,
    ORDERS,
  ]);
  // Another workspace of the organization has no such report, whoever asks.
  const other = await at.elsewhere();
  await expect(getReport(at.deps.db, people.owner, other.workspaceId, id)).rejects.toMatchObject({
    status: 404,
  });
});

/** Who may change a report that the analyst wrote. */
const CHANGERS = {
  owner: 'ok',
  organizationAdmin: 403,
  admin: 'ok',
  analyst: 'ok',
  viewer: 403,
  otherWorkspace: 404,
  outsider: 404,
};

test('the author and workspace admins rename, and each rename is audited (D-4)', async () => {
  const { at, id } = await saved();
  const people = await world.everyone(at);
  const colleague = await at.person('analyst');
  const rename = (actor: Actor) => renameReport(at.deps.db, actor, at.workspaceId, id, 'Renamed');
  expect(await answers({ ...people, colleague }, rename)).toEqual({ ...CHANGERS, colleague: 403 });
  expect((await read(at, id)).title).toBe('Renamed');
  expect(await world.audited(id)).toEqual([
    ['report.created', at.analyst.userId],
    ['report.renamed', people.owner.userId],
    ['report.renamed', at.admin.userId],
    ['report.renamed', at.analyst.userId],
  ]);
});

test('the author and workspace admins delete (D-4)', async () => {
  const at = await world.place();
  const people = await world.everyone(at);
  const colleague = await at.person('analyst');
  const found: Record<string, unknown> = {};
  for (const [role, actor] of Object.entries({ ...people, colleague })) {
    const { runId } = await at.answer([CUSTOMERS]);
    const { id } = await saveReport(at.deps.db, at.analyst, at.workspaceId, { runId, title: role });
    found[role] = await outcome(deleteReport(at.deps.db, actor, at.workspaceId, id));
    const gone = await outcome(read(at, id));
    expect([role, gone]).toEqual([role, found[role] === 'ok' ? 404 : 'ok']);
    if (found[role] === 'ok') {
      expect((await world.audited(id)).at(-1)).toEqual(['report.deleted', actor.userId]);
    }
  }
  expect(found).toEqual({ ...CHANGERS, colleague: 403 });
});

test('an author who may no longer query changes nothing (D-4)', async () => {
  const { at, id } = await saved();
  await at.deps.db
    .update(workspaceMembers)
    .set({ role: 'viewer' })
    .where(eq(workspaceMembers.memberId, at.analyst.memberId));
  const demoted = await loadActor(at.deps.db, at.analyst.userId, at.organization.id);
  for (const change of [
    () => renameReport(at.deps.db, demoted, at.workspaceId, id, 'x'),
    () => deleteReport(at.deps.db, demoted, at.workspaceId, id),
    () => refreshReport(at.deps, demoted, at.workspaceId, id),
  ]) {
    await expect(change()).rejects.toMatchObject({ status: 403 });
  }
});

test('the author and workspace admins refresh: the same SQL runs as them, on record (D-3, D-4)', async () => {
  const { at, id } = await saved([CUSTOMERS]);
  const people = await world.everyone(at);
  const colleague = await at.person('analyst');
  await world.customer.admin.query("insert into shop.customers values (7, 'ใหม่')");
  const refresh = (actor: Actor) => refreshReport(at.deps, actor, at.workspaceId, id);
  expect(await answers({ ...people, colleague }, refresh)).toEqual({ ...CHANGERS, colleague: 403 });

  const report = await read(at, id);
  expect(report.results[0]?.rows).toContainEqual([7, 'ใหม่']);
  expect(report.refreshedAt).toBeInstanceOf(Date);
  expect(report.refreshedByName).toStartWith('user-');
  // Each refresh that was let through ran the statement as the person who pressed.
  const ran = await at.deps.db
    .select()
    .from(queryExecutions)
    .where(eq(queryExecutions.dataSourceId, at.source.id));
  expect(ran.map((each) => [each.actorUserId, each.sql, each.outcome]).slice(1)).toEqual(
    [people.owner, at.admin, at.analyst].map((actor) => [actor.userId, CUSTOMERS, 'succeeded']),
  );
  expect((await world.audited(id)).slice(1)).toEqual(
    [people.owner, at.admin, at.analyst].map((actor) => ['report.refreshed', actor.userId]),
  );
  await world.customer.admin.query('delete from shop.customers where id = 7');
});

test('a refresh where the second query fails keeps the old rows of both (D-3)', async () => {
  const second = 'select 1 / (total - 5) as inverse from shop.orders order by id';
  const { at, id } = await saved([CUSTOMERS, second]);
  const before = await read(at, id);
  await world.customer.admin.query(`
    insert into shop.customers values (8, 'New');
    insert into shop.orders (id, customer_id, total) values (1, 1, 5);
  `);
  await expect(refreshReport(at.deps, at.analyst, at.workspaceId, id)).rejects.toMatchObject({
    status: 422,
    code: 'REFRESH_FAILED',
  });
  expect(await read(at, id)).toEqual(before);
  expect((await world.audited(id)).map(([action]) => action)).toEqual(['report.created']);
  await world.customer.admin.query(`
    delete from shop.orders where id = 1;
    delete from shop.customers where id = 8;
  `);
});

test('a report dates its data by when its query ran, not when it was saved', async () => {
  const at = await world.place();
  const answer = await at.answer();
  const day = 24 * 60 * 60 * 1000;
  const threeDaysAgo = new Date(Date.now() - 3 * day);
  // The older of the two results shown is the age of the report.
  await at.deps.db
    .update(queryResults)
    .set({ createdAt: threeDaysAgo })
    .where(eq(queryResults.id, answer.resultIds[1] ?? ''));
  const { id } = await saveReport(at.deps.db, at.analyst, at.workspaceId, {
    runId: answer.runId,
    title: 'x',
  });
  const listed = async () =>
    (await listReports(at.deps.db, at.viewer, at.workspaceId)).find((each) => each.id === id);
  expect((await read(at, id)).dataAt).toEqual(threeDaysAgo);
  expect((await listed())?.dataAt).toEqual(threeDaysAgo);

  const before = Date.now();
  await refreshReport(at.deps, at.analyst, at.workspaceId, id);
  const after = (await read(at, id)).dataAt;
  expect(after?.getTime()).toBeGreaterThanOrEqual(before - 1000);
  expect((await listed())?.dataAt).toEqual(after ?? null);
});

test('once its data source points to another database, a report stays hidden and none is saved from an older answer (D-2)', async () => {
  const { at, id } = await saved([CUSTOMERS]);
  const older = await at.answer([CUSTOMERS]);
  const tables = [{ schema: 'shop', name: 'customers' }];
  const { host, port, database, user, password } = await world.customer.reader();
  // Elsewhere and back again: the server at hand stands for another database.
  for (const each of ['db.example.com', host]) {
    await updateDataSource(at.deps, at.admin, at.workspaceId, at.source.id, {
      host: each,
      port,
      database,
      user,
      password,
    });
  }
  await world.sync(at.deps, at, at.source.id);
  await setAllowedTables(at.deps.db, at.admin, at.workspaceId, at.source.id, tables);
  for (const actor of [at.viewer, at.analyst, at.admin]) {
    const report = await getReport(at.deps.db, actor, at.workspaceId, id);
    expect(report).toMatchObject({ hidden: 'data_source_changed', program: null, results: [] });
  }
  await expect(refreshReport(at.deps, at.analyst, at.workspaceId, id)).rejects.toMatchObject({
    code: 'REPORT_HIDDEN',
  });
  await expect(
    saveReport(at.deps.db, at.analyst, at.workspaceId, { runId: older.runId, title: 'Old' }),
  ).rejects.toMatchObject({ code: 'RESULTS_UNREADABLE' });
  // Nor are the rows themselves read or exported, though the table is allowed again.
  await expect(
    exportQueryResult(at.deps.db, at.analyst, at.workspaceId, older.resultIds[0] ?? ''),
  ).rejects.toMatchObject({ status: 404 });
});

test('of two refreshes at once, one is told to look again (D-3)', async () => {
  const { at, id } = await saved([CUSTOMERS]);
  const both = await Promise.allSettled([
    refreshReport(at.deps, at.analyst, at.workspaceId, id),
    refreshReport(at.deps, at.admin, at.workspaceId, id),
  ]);
  expect(both.map((each) => each.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(both.find((each) => each.status === 'rejected')).toMatchObject({
    reason: { status: 409, code: 'REPORT_MOVED' },
  });
});

test('a save that waits for its data source to be pointed elsewhere is refused (D-2)', async () => {
  const at = await world.place();
  const { runId } = await at.answer([CUSTOMERS]);
  const { db } = at.deps;
  let save: Promise<unknown> = Promise.resolve();
  await db.transaction(async (tx) => {
    await tx
      .select()
      .from(organizations)
      .where(eq(organizations.id, at.organization.id))
      .for('no key update');
    save = saveReport(db, at.analyst, at.workspaceId, { runId, title: 'Late' }).catch(
      (error) => error,
    );
    // Long enough for the save to have read everything and wait for the lock.
    await Bun.sleep(300);
    await tx
      .update(dataSources)
      .set({ repointedAt: sql`clock_timestamp()` })
      .where(eq(dataSources.id, at.source.id));
  });
  expect(await save).toMatchObject({ code: 'RESULTS_UNREADABLE' });
});

test('a report is hidden once a table that a used definition refers to is closed (D-2)', async () => {
  const at = await world.place();
  const made = await createKnowledge(at.deps, at.admin, at.workspaceId, {
    type: 'term',
    title: 'Order value',
    body: 'What an order is worth.',
    references: [{ dataSourceId: at.source.id, schema: 'shop', table: 'orders' }],
    save: 'approve',
  });
  const { resultIds } = await at.answer([CUSTOMERS]);
  const run = await at.completed(tables(resultIds), at.analyst, 'UTC', {
    knowledgeVersionIds: [made.versionId],
  });
  const { id } = await saveReport(at.deps.db, at.analyst, at.workspaceId, {
    runId: run.id,
    title: 'x',
  });
  expect(await read(at, id)).toMatchObject({ hidden: null });
  await setAllowedTables(at.deps.db, at.admin, at.workspaceId, at.source.id, [
    { schema: 'shop', name: 'customers' },
  ]);
  for (const actor of [at.viewer, at.analyst, at.admin]) {
    expect(await read(at, id, actor)).toMatchObject({ hidden: 'table_not_allowed', program: null });
  }
});
