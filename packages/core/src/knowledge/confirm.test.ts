import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { auditEntries, dataSources } from '@datapilot/db';
import { createTestDatabase, createWorkspace, type TestDatabase } from '@datapilot/db/testing';
import { eq, sql } from 'drizzle-orm';
import { updateDataSource } from '../data-sources/index.ts';
import {
  approveKnowledgeVersion,
  confirmDataSourceKnowledge,
  confirmKnowledge,
  findKnowledgeConflicts,
  getKnowledge,
  getKnowledgeVersion,
  listKnowledge,
  proposeKnowledge,
  retrievableKnowledge,
  saveKnowledgeVersion,
} from './index.ts';
import {
  createKnowledgeWorld,
  type KnowledgeWorld,
  readOf,
  refused,
  SHOP,
  term,
  write,
} from './testing.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

/** The host changes, and the new database is synced and its tables allowed again. */
async function move(w: KnowledgeWorld, source: Awaited<ReturnType<KnowledgeWorld['source']>>) {
  await updateDataSource(w.deps, w.people.admin, w.workspaceId, source.id, {
    host: `moved-${crypto.randomUUID()}.example.com`,
    password: 'secret',
  });
  await source.snapshot(SHOP, new Date(Date.now() + 1000));
  await source.allow('orders', 'customers');
}

async function setup() {
  const w = await createKnowledgeWorld(database);
  const source = await w.source();
  const used = async () =>
    (await retrievableKnowledge(w.db, w.people.analyst, w.workspaceId))
      .map((entry) => entry.title)
      .sort();
  const why = async (actor = w.people.analyst) =>
    Object.fromEntries(
      (await listKnowledge(w.db, actor, w.workspaceId)).map((entry) => [
        entry.title,
        entry.notUsed,
      ]),
    );
  /** As a person reads it: when each data source it speaks of was last pointed elsewhere. */
  const seen = async (itemId: string) =>
    (await getKnowledge(w.db, w.people.admin, w.workspaceId, itemId)).repointedAt;
  const confirm = async (item: { id: string; versionId: string }, actor = w.people.admin) =>
    confirmKnowledge(w.db, actor, w.workspaceId, item.id, {
      versionId: item.versionId,
      repointedAt: await seen(item.id),
    });
  const pointedAt = async (id: string) => {
    const [row] = await w.db.select().from(dataSources).where(eq(dataSources.id, id));
    return row?.repointedAt?.toISOString() ?? null;
  };
  const confirmAll = async (id: string, actor = w.people.admin) =>
    confirmDataSourceKnowledge(w.db, actor, w.workspaceId, id, {
      repointedAt: await pointedAt(id),
    });
  const orders = [{ dataSourceId: source.id, schema: 'shop', table: 'orders' }];
  return { w, source, used, why, confirm, confirmAll, seen, pointedAt, orders };
}

const changed = { reason: 'database_changed' as const };

describe('knowledge written for another database', () => {
  test('is not used until confirmed, for its own data source and every one it names', async () => {
    const { w, source, used, why, confirm, orders } = await setup();
    const own = await write(w, term('own', { dataSourceId: source.id }));
    const names = await write(w, term('names', { references: orders }));
    await write(w, term('neither'));
    await move(w, source);

    expect(await used()).toEqual(['neither']);
    expect(await why()).toEqual({ own: changed, names: changed, neither: null });
    // It stays readable, with the reason.
    const read = await getKnowledge(w.db, w.people.analyst, w.workspaceId, own.id);
    expect(read).toMatchObject({ notUsed: changed, hidden: false });
    const cited = await getKnowledgeVersion(w.db, w.people.analyst, w.workspaceId, own.versionId);
    expect(cited.current).toBe(false);

    await confirm(own);
    await confirm(names);
    expect(await used()).toEqual(['names', 'neither', 'own']);
    const after = await getKnowledge(w.db, w.people.analyst, w.workspaceId, own.id);
    expect(after.versions).toMatchObject([
      { id: own.versionId, confirmedByUserId: w.people.admin.userId },
    ]);
    expect(after.versions[0]?.confirmedAt).toBeInstanceOf(Date);
    const audit = await w.db.select().from(auditEntries).where(eq(auditEntries.targetId, own.id));
    expect(audit.map((each) => each.action).sort()).toEqual([
      'knowledge.confirmed',
      'knowledge.created',
    ]);
  });

  test('approving a proposal after the move is the confirmation', async () => {
    const { w, source, used } = await setup();
    const made = await proposeKnowledge(
      w.deps,
      w.people.analyst,
      w.workspaceId,
      { type: 'term', title: 'proposed', body: 'x', dataSourceId: source.id, confidence: 'low' },
      { agentRunId: crypto.randomUUID() },
    );
    await move(w, source);
    await approveKnowledgeVersion(w.deps, w.people.admin, w.workspaceId, made.id, made.versionId, {
      approvedVersionId: null,
    });
    expect(await used()).toEqual(['proposed']);
  });

  test('neither conflicts nor overrides until confirmed', async () => {
    const { w, source, confirm } = await setup();
    const metric = (title: string, statement: string) =>
      write(w, {
        ...term(title, { dataSourceId: source.id }),
        type: 'metric',
        details: { sql: statement },
      });
    await write(w, term('Net sales'));
    const narrower = await write(w, term('Net sales', { dataSourceId: source.id }));
    await metric('Orders (count)', 'select count(*) from shop.orders');
    await metric('count', 'select count(id) from shop.orders');
    const found = () => findKnowledgeConflicts(w.deps, w.people.admin, w.workspaceId);
    expect((await found()).overrides).toHaveLength(1);
    expect((await found()).conflicts).toHaveLength(1);
    await move(w, source);
    expect(await found()).toEqual({ conflicts: [], overrides: [] });
    await confirm(narrower);
    expect((await found()).overrides).toHaveLength(1);
  });

  test('a data source that moved since it was read is not vouched for', async () => {
    const { w, source, used, seen, pointedAt, orders } = await setup();
    const other = await w.source();
    const both = [...orders, { ...orders[0], dataSourceId: other.id } as (typeof orders)[number]];
    const item = await write(w, term('both', { references: both }));
    await move(w, source);
    const read = await seen(item.id);
    const all = await pointedAt(source.id);
    // The one it was not waiting for moves while the person decides.
    await move(w, other);
    const one = () =>
      confirmKnowledge(w.db, w.people.admin, w.workspaceId, item.id, {
        versionId: item.versionId,
        repointedAt: read,
      });
    expect(await refused(one())).toBe('409 KNOWLEDGE_MOVED');
    await move(w, source);
    expect(
      await refused(
        confirmDataSourceKnowledge(w.db, w.people.admin, w.workspaceId, source.id, {
          repointedAt: all,
        }),
      ),
    ).toBe('409 KNOWLEDGE_MOVED');
    expect(await used()).toEqual([]);
  });

  test('all at once leaves what answers would not use again', async () => {
    const { w, source, used, why, confirmAll, orders } = await setup();
    await write(w, term('kept', { references: orders }));
    await write(
      w,
      term('lost column', {
        references: [{ ...(orders[0] as (typeof orders)[number]), column: 'total' }],
      }),
    );
    await move(w, source);
    await source.snapshot(
      SHOP.map((object) =>
        object.name === 'orders'
          ? { ...object, columns: object.columns.filter((column) => column.name !== 'total') }
          : object,
      ),
      new Date(Date.now() + 2000),
    );
    expect(await confirmAll(source.id)).toEqual({ count: 1 });
    expect(await used()).toEqual(['kept']);
    expect((await why())['lost column']).toEqual(changed);
  });

  test('all of a data source at once, with the count', async () => {
    const { w, source, used, confirmAll, orders } = await setup();
    const other = await w.source();
    await write(w, term('one', { dataSourceId: source.id }));
    await write(w, term('two', { references: orders }));
    // Speaks about two moved databases: one call cannot vouch for both.
    const both = [...orders, { ...orders[0], dataSourceId: other.id } as (typeof orders)[number]];
    await write(w, term('both', { references: both }));
    await write(w, term('elsewhere', { dataSourceId: other.id }));
    await move(w, source);
    await move(w, other);
    const all = (actor = w.people.admin) => confirmAll(source.id, actor);
    expect(await refused(all(w.people.analyst))).toBe('403 FORBIDDEN');
    expect(await all()).toEqual({ count: 2 });
    expect(await used()).toEqual(['one', 'two']);
    expect(await all()).toEqual({ count: 0 });
  });

  test('takes an approver of this workspace and the version in use', async () => {
    const { w, source, confirm } = await setup();
    const item = await write(w, term('t', { dataSourceId: source.id }));
    await move(w, source);
    expect(await refused(confirm(item, w.people.analyst))).toBe('403 FORBIDDEN');
    expect(await refused(confirm(item, w.people.viewer))).toBe('403 FORBIDDEN');
    expect(await refused(confirm(item, w.people.orgAdmin))).toBe('403 FORBIDDEN');

    const elsewhere = await createWorkspace(w.db, w.organization.id);
    expect(
      await refused(
        confirmKnowledge(w.db, w.people.owner, elsewhere.id, item.id, {
          versionId: item.versionId,
          repointedAt: {},
        }),
      ),
    ).toBe('404 NOT_FOUND');
    const stranger = await createKnowledgeWorld(database);
    expect(
      await refused(
        confirmKnowledge(w.db, stranger.people.owner, w.workspaceId, item.id, {
          versionId: item.versionId,
          repointedAt: {},
        }),
      ),
    ).toBe('404 NOT_FOUND');
    expect(
      await refused(
        confirmDataSourceKnowledge(w.db, stranger.people.owner, w.workspaceId, source.id, {
          repointedAt: null,
        }),
      ),
    ).toBe('404 NOT_FOUND');

    await saveKnowledgeVersion(w.deps, w.people.admin, w.workspaceId, item.id, {
      title: 't',
      body: 'newer',
      save: 'approve',
      read: await readOf(w.db, item.id),
    });
    expect(await refused(confirm(item))).toBe('409 KNOWLEDGE_MOVED');
  });

  test('a move after the confirmation asks again', async () => {
    const { w, source, used, confirm } = await setup();
    const item = await write(w, term('t', { dataSourceId: source.id }));
    await move(w, source);
    await confirm(item);
    await move(w, source);
    expect(await used()).toEqual([]);
    await w.db
      .update(dataSources)
      .set({ repointedAt: sql`null` })
      .where(eq(dataSources.id, source.id));
    expect(await used()).toEqual(['t']);
  });
});

describe('a column it names was removed (K12)', () => {
  const without = SHOP.map((table) => ({
    ...table,
    columns: table.columns.filter((column) => column.name !== 'total'),
  }));

  test('is not used until an approver says it still holds', async () => {
    const { w, source, used, why, confirm } = await setup();
    const item = await write(
      w,
      term('total', {
        references: [{ dataSourceId: source.id, schema: 'shop', table: 'orders', column: 'total' }],
      }),
    );
    await source.snapshot(without, new Date(Date.now() + 1000));
    expect(await why()).toEqual({
      total: { reason: 'column_removed', column: 'shop.orders.total' },
    });
    expect(await used()).toEqual([]);
    await confirm(item);
    expect(await used()).toEqual(['total']);
    const read = await getKnowledge(w.db, w.people.admin, w.workspaceId, item.id);
    expect(read).toMatchObject({ needsReview: false, notUsed: null });
  });
});

test('versions are indexed by the run that proposed them', async () => {
  const { rows } = await database.pool.query(
    "select indexdef from pg_indexes where tablename = 'knowledge_versions'",
  );
  expect(rows.map((row) => row.indexdef).join('\n')).toContain('(agent_run_id)');
});

test('the list and a cited version say what to check', async () => {
  const { w, source } = await setup();
  const item = await write(w, term('t', { dataSourceId: source.id }));
  await move(w, source);
  const [entry] = await listKnowledge(w.db, w.people.admin, w.workspaceId);
  expect(entry?.movedSources).toEqual([
    { id: source.id, name: expect.any(String), repointedAt: expect.any(String) },
  ]);
  const cited = await getKnowledgeVersion(w.db, w.people.analyst, w.workspaceId, item.versionId);
  expect(cited.notUsed).toEqual(changed);
});
