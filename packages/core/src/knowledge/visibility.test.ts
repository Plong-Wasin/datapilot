import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { dataSources } from '@datapilot/db';
import { createTestDatabase, createWorkspace, type TestDatabase } from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import { deleteDataSource } from '../data-sources/index.ts';
import {
  createKnowledge,
  getKnowledge,
  listKnowledge,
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

const world = () => createKnowledgeWorld(database);
type Actor = KnowledgeWorld['people']['admin'];

const titles = async (w: KnowledgeWorld, actor: Actor, dataSourceId?: string) =>
  (await listKnowledge(w.db, actor, w.workspaceId, { dataSourceId }))
    .map((entry) => (entry.hidden ? `${entry.title} (hidden)` : entry.title))
    .sort();

const orders = (dataSourceId: string) => [{ dataSourceId, schema: 'shop', table: 'orders' }];

describe('who sees what (K5, K9)', () => {
  test('by scope, state, allowed table and role', async () => {
    const w = await world();
    const source = await w.source();
    const closing = await w.source();
    await write(w, term('org'), w.people.owner, 'organization');
    await write(w, term('workspace'));
    await write(w, term('source', { dataSourceId: source.id }));
    await write(w, term('about orders', { references: orders(closing.id) }));
    await write(w, term('gone source', { dataSourceId: closing.id }));
    await write(w, term('draft', { save: 'draft' }));
    await write(w, term('pending', { save: 'submit' }), w.people.analyst);

    // Another organization, and another workspace of this one, never show.
    const other = await world();
    await write(other, term('their workspace'));
    await write(other, term('their organization'), other.people.owner, 'organization');
    const elsewhere = await createWorkspace(w.db, w.organization.id);
    await createKnowledge(w.deps, w.people.owner, elsewhere.id, term('other workspace'));

    const approved = ['about orders', 'gone source', 'org', 'source', 'workspace'];
    const all = [...approved, 'draft', 'pending'].sort();
    for (const actor of [w.people.owner, w.people.admin]) {
      expect(await titles(w, actor)).toEqual(all);
    }
    expect(await titles(w, w.people.analyst)).toEqual(all);
    expect(await titles(w, w.people.viewer)).toEqual(approved);

    await closing.allow('customers');
    await w.db
      .update(dataSources)
      .set({ deletedAt: new Date() })
      .where(eq(dataSources.id, source.id));
    const marked = all.map((title) =>
      title === 'about orders' || title === 'source' ? `${title} (hidden)` : title,
    );
    expect(await titles(w, w.people.admin)).toEqual(marked);
    expect(await titles(w, w.people.owner)).toEqual(marked);
    expect(await titles(w, w.people.analyst)).toEqual([
      'draft',
      'gone source',
      'org',
      'pending',
      'workspace',
    ]);
    expect(await titles(w, w.people.viewer)).toEqual(['gone source', 'org', 'workspace']);
    // What an answer may rest on leaves hidden items out for admins too.
    const used = await retrievableKnowledge(w.db, w.people.admin, w.workspaceId);
    expect(used.map((entry) => entry.title).sort()).toEqual(['gone source', 'org', 'workspace']);

    // An organization admin, and a member without a workspace role, have no role here.
    const list = (actor: Actor) => refused(listKnowledge(w.db, actor, w.workspaceId));
    expect(await list(w.people.orgAdmin)).toBe('403 FORBIDDEN');
    expect(await list(await w.member('member'))).toBe('404 NOT_FOUND');
  });

  test('organization items: everyone with a role somewhere reads, owners and admins see drafts', async () => {
    const w = await world();
    await write(w, term('in use'), w.people.owner, 'organization');
    await write(w, term('unfinished', { save: 'draft' }), w.people.owner, 'organization');
    const list = async (actor: Actor) =>
      (await listKnowledge(w.db, actor, undefined)).map((entry) => entry.title).sort();
    for (const actor of [w.people.admin, w.people.analyst, w.people.viewer]) {
      expect(await list(actor)).toEqual(['in use']);
    }
    for (const actor of [w.people.owner, w.people.orgAdmin]) {
      expect(await list(actor)).toEqual(['in use', 'unfinished']);
    }
    expect(await refused(listKnowledge(w.db, await w.member('member'), undefined))).toBe(
      '403 FORBIDDEN',
    );
  });

  test('a hidden item is not there for an analyst, to read or to write', async () => {
    const w = await world();
    const source = await w.source();
    const item = await write(w, term('about orders', { references: orders(source.id) }));
    await source.allow();
    const read = (actor: Actor) => refused(getKnowledge(w.db, actor, w.workspaceId, item.id));
    expect(await read(w.people.analyst)).toBe('404 NOT_FOUND');
    expect(await read(w.people.admin)).toBe('accepted');
    const edit = saveKnowledgeVersion(w.deps, w.people.analyst, w.workspaceId, item.id, {
      title: 'about orders',
      body: '',
      save: 'submit',
      read: await readOf(w.db, item.id),
    });
    expect(await refused(edit)).toBe('404 NOT_FOUND');
  });

  test('a pending version about a closed table is left out, not the item', async () => {
    const w = await world();
    const source = await w.source();
    const item = await write(w, term('t'));
    await saveKnowledgeVersion(w.deps, w.people.admin, w.workspaceId, item.id, {
      title: 't',
      body: '',
      references: orders(source.id),
      save: 'submit',
      read: await readOf(w.db, item.id),
    });
    await source.allow();
    const seen = await getKnowledge(w.db, w.people.analyst, w.workspaceId, item.id);
    expect(seen.versions.map((version) => version.number)).toEqual([1]);
  });

  test('deleting the data source hides its items', async () => {
    const w = await world();
    const source = await w.source();
    await write(w, term('source', { dataSourceId: source.id }));
    await deleteDataSource(w.db, w.people.admin, w.workspaceId, source.id);
    expect(await titles(w, w.people.analyst)).toEqual([]);
    expect(await titles(w, w.people.admin)).toEqual(['source (hidden)']);
  });
});

describe('what a version may speak about', () => {
  test('an organization item is text only', async () => {
    const w = await world();
    const source = await w.source();
    const table = { dataSourceId: source.id, schema: 'shop', table: 'orders' };
    for (const input of [
      term('a', { references: [table] }),
      term('b', { type: 'metric', details: { sql: 'select 1' } }),
      term('c', { evidence: { tables: [table] } }),
      term('d', { evidence: { queryExecutionIds: [crypto.randomUUID()] } }),
    ]) {
      expect(await refused(write(w, input, w.people.owner, 'organization'))).toBe(
        '422 KNOWLEDGE_ORGANIZATION_TEXT_ONLY',
      );
    }
    const unit = term('e', { type: 'metric', details: { unit: 'THB' } });
    expect(await refused(write(w, unit, w.people.owner, 'organization'))).toBe('accepted');
  });

  test('references are checked against the latest snapshot (T4)', async () => {
    const w = await world();
    const source = await w.source();
    const refer = (table: string, column?: string, actor = w.people.admin) =>
      refused(
        write(
          w,
          term(`${table}.${column}.${actor.userId}`, {
            save: 'draft',
            references: [{ dataSourceId: source.id, schema: 'shop', table, column }],
          }),
          actor,
        ),
      );
    expect(await refer('orders', 'total')).toBe('accepted');
    expect(await refer('nothing')).toBe('422 KNOWLEDGE_REFERENCE');
    expect(await refer('orders', 'nothing')).toBe('422 KNOWLEDGE_REFERENCE');
    // A closed table: an admin may speak about it, an analyst cannot tell it from a missing one.
    expect(await refer('secrets')).toBe('accepted');
    expect(await refer('secrets', undefined, w.people.analyst)).toBe('422 KNOWLEDGE_REFERENCE');

    const other = await world();
    const theirs = await other.source();
    const foreign = term('foreign', { references: orders(theirs.id) });
    expect(await refused(write(w, foreign))).toBe('404 NOT_FOUND');
    expect(await refused(write(w, term('x', { dataSourceId: theirs.id })))).toBe('404 NOT_FOUND');
    const second = await w.source();
    const crossed = term('y', { dataSourceId: source.id, references: orders(second.id) });
    expect(await refused(write(w, crossed))).toBe('422 KNOWLEDGE_REFERENCE');
  });

  test('SQL passes the guard, adds its tables, and closing one hides the item (K9)', async () => {
    const w = await world();
    const source = await w.source();
    const metric = (title: string, sql: string) =>
      term(title, { type: 'metric', dataSourceId: source.id, details: { sql } });
    await expect(write(w, metric('bad', 'select token from shop.secrets'))).rejects.toMatchObject({
      status: 422,
      code: 'SQL_REFUSED',
      message: expect.stringContaining('"shop.secrets" is not an allowed table'),
    });
    const item = await write(
      w,
      metric(
        'sales',
        'select sum(o.total) from shop.orders o join shop.customers c on c.id = o.customer_id',
      ),
    );
    const [version] = (await getKnowledge(w.db, w.people.admin, w.workspaceId, item.id)).versions;
    expect(version?.references).toEqual(
      expect.arrayContaining([
        { dataSourceId: source.id, schema: 'shop', table: 'orders' },
        { dataSourceId: source.id, schema: 'shop', table: 'customers' },
      ]),
    );
    await source.allow('orders');
    expect(await titles(w, w.people.analyst)).toEqual([]);
    expect(await titles(w, w.people.admin)).toEqual(['sales (hidden)']);
  });

  test('details belong to their type, and SQL and relationships to a data source', async () => {
    const w = await world();
    const source = await w.source();
    const side = (table: string, column: string) => ({
      schema: 'shop',
      table,
      columns: [column],
    });
    const save = (input: Parameters<typeof term>[1]) => refused(write(w, term('r', input)));
    expect(await save({ type: 'query', details: {} })).toBe('422 KNOWLEDGE_DETAILS');
    expect(await save({ type: 'term', details: { unit: 'x' } })).toBe('422 KNOWLEDGE_DETAILS');
    expect(await save({ type: 'query', details: { sql: 'select 1' } })).toBe(
      '422 KNOWLEDGE_NEEDS_DATA_SOURCE',
    );
    const details = { from: side('orders', 'customer_id'), to: side('customers', 'id') };
    const item = await write(
      w,
      term('orders to customers', { type: 'relationship', dataSourceId: source.id, details }),
    );
    const [version] = (await getKnowledge(w.db, w.people.admin, w.workspaceId, item.id)).versions;
    expect(version?.references).toHaveLength(2);
  });

  test('a body holds no link and no image', async () => {
    const w = await world();
    for (const body of [
      '[here](https://a.test)',
      '![x](y.png)',
      '<img src=x>',
      'see https://a.test',
      '[a]: /b',
    ]) {
      expect(await refused(write(w, term(body.slice(0, 5), { body })))).toBe('422 VALIDATION');
    }
    expect(await refused(write(w, term('ok', { body: '**bold** `a < b` and [1]' })))).toBe(
      'accepted',
    );
  });
});

describe('conflicts across scopes (K11, K12)', () => {
  test('a narrower item with the same title overrides the wider one', async () => {
    const w = await world();
    const source = await w.source();
    const org = await write(w, term('Net sales'), w.people.owner, 'organization');
    const workspace = await write(w, term('net SALES'));
    const narrow = await write(w, term('Net sales', { dataSourceId: source.id }));
    const overrides = async (dataSourceId?: string) =>
      new Map(
        (await listKnowledge(w.db, w.people.viewer, w.workspaceId, { dataSourceId })).map(
          (entry) => [entry.id, entry.overriddenByItemId],
        ),
      );
    expect(await overrides()).toEqual(
      new Map([
        [org.id, workspace.id],
        [workspace.id, null],
        [narrow.id, null],
      ]),
    );
    expect(await overrides(source.id)).toEqual(
      new Map([
        [org.id, narrow.id],
        [workspace.id, narrow.id],
        [narrow.id, null],
      ]),
    );
    const used = await retrievableKnowledge(w.db, w.people.admin, w.workspaceId, source.id);
    expect(used.map((entry) => entry.versionId)).toEqual([narrow.versionId]);
  });

  test('a removed column flags the item, a removed table hides it (K12)', async () => {
    const w = await world();
    const source = await w.source();
    await write(
      w,
      term('total', {
        references: [{ dataSourceId: source.id, schema: 'shop', table: 'orders', column: 'total' }],
      }),
    );
    const flags = async () =>
      (await listKnowledge(w.db, w.people.admin, w.workspaceId)).map((entry) => [
        entry.hidden,
        entry.needsReview,
      ]);
    expect(await flags()).toEqual([[false, false]]);
    const orderTable = (columns: string[]) => ({
      schema: 'shop',
      name: 'orders',
      kind: 'table' as const,
      comment: null,
      rowEstimate: null,
      columns: columns.map((name) => ({ name, dataType: 'text', nullable: true, comment: null })),
      primaryKey: [],
      foreignKeys: [],
    });
    await source.snapshot([orderTable(['id'])], new Date(Date.now() + 1000));
    expect(await flags()).toEqual([[false, true]]);
    expect(await titles(w, w.people.analyst)).toEqual(['total']);
    await source.snapshot([], new Date(Date.now() + 2000));
    expect(await titles(w, w.people.analyst)).toEqual([]);
    expect(await titles(w, w.people.admin)).toEqual(['total (hidden)']);
  });
});

describe('finding by title', () => {
  test('a Thai title is found by part of its text', async () => {
    const w = await world();
    await write(w, term('ยอด\u2060ขายสุทธิ'));
    await write(w, term('กำไรขั้นต้น'));
    await write(w, term('ร่างใหม่', { save: 'draft' }));
    const find = async (q: string, type?: 'term' | 'rule') =>
      (await listKnowledge(w.db, w.people.analyst, w.workspaceId, { q, type })).map(
        (entry) => entry.title,
      );
    expect(await find('ขายสุท')).toEqual(['ยอด\u2060ขายสุทธิ']);
    expect(await find('ยอดขาย')).toEqual(['ยอด\u2060ขายสุทธิ']);
    expect(await find('ร่าง')).toEqual(['ร่างใหม่']);
    expect(await find('ไม่มี')).toEqual([]);
    expect(await find('', 'rule')).toEqual([]);
  });
});

test('a column used only in the SQL counts as a reference, so its removal marks the item', async () => {
  const w = await world();
  const source = await w.source();
  const item = await write(w, {
    type: 'metric',
    title: 'Total',
    body: 'The total.',
    dataSourceId: source.id,
    details: { sql: 'select sum(o.total) from shop.orders o' },
    save: 'approve',
  });
  const [before] = (await getKnowledge(w.db, w.people.admin, w.workspaceId, item.id)).versions;
  expect(before?.references).toContainEqual({
    dataSourceId: source.id,
    schema: 'shop',
    table: 'orders',
    column: 'total',
    fromSql: true,
  });
  // Not the columns it does not use.
  expect(before?.references.map((each) => each.column).filter(Boolean)).toEqual(['total']);
  await source.snapshot(
    SHOP.map((table) => ({
      ...table,
      columns: table.columns.filter((column) => column.name !== 'total'),
    })),
    new Date(Date.now() + 1000),
  );
  const after = await getKnowledge(w.db, w.people.admin, w.workspaceId, item.id);
  expect(after).toMatchObject({
    needsReview: true,
    notUsed: { reason: 'column_removed', column: 'shop.orders.total' },
  });
});
