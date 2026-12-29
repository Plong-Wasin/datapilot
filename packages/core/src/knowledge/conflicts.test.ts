import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { dataSources } from '@datapilot/db';
import { createTestDatabase, createWorkspace, type TestDatabase } from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import { findKnowledgeConflicts } from './conflicts.ts';
import { createKnowledge, deprecateKnowledge } from './index.ts';
import { createKnowledgeWorld, refused, term, write } from './testing.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

const parser = { url: process.env.TEST_SQL_PARSER_URL ?? 'http://127.0.0.1:58080' };
const DIALECTS = ['postgresql', 'sqlserver'] as const;

async function setup(type: (typeof DIALECTS)[number] = 'postgresql') {
  const w = await createKnowledgeWorld(database);
  const deps = { ...w.deps, parser };
  const source = await w.source();
  await w.db.update(dataSources).set({ type }).where(eq(dataSources.id, source.id));
  const world = { ...w, deps };
  const metric = (title: string, sql: string, dataSourceId = source.id) =>
    write(world, term(title, { type: 'metric', dataSourceId, details: { sql } }));
  const found = (actor = w.people.admin) => findKnowledgeConflicts(deps, actor, w.workspaceId);
  /** The titles of each conflict, with its reason. */
  const conflicts = async (actor = w.people.admin) =>
    (await found(actor)).conflicts.map((each) => [
      each.reason,
      ...each.items.map((item) => item.title).sort(),
    ]);
  return { w: world, source, metric, found, conflicts };
}

const SALES = 'select sum(o.total) from shop.orders o';
const NET = "select sum(o.total) from shop.orders o where o.id <> 'x'";

describe.each(DIALECTS)('metrics of one name (%s)', (type) => {
  test('different SQL is a conflict, in any case, spacing and punctuation', async () => {
    const { metric, found, source } = await setup(type);
    const a = await metric('Net sales', SALES);
    const b = await metric('net-SALES.', NET);
    const { conflicts } = await found();
    expect(conflicts).toEqual([
      {
        reason: 'metric_sql',
        dataSourceId: source.id,
        items: expect.arrayContaining([
          { itemId: a.id, versionId: a.versionId, title: 'Net sales' },
          { itemId: b.id, versionId: b.versionId, title: 'net-SALES.' },
        ]),
        differs: { sql: expect.arrayContaining([SALES, NET]) },
      },
    ]);
  });

  test('the same SQL written another way is not', async () => {
    const { metric, conflicts } = await setup(type);
    await metric('Net sales', SALES);
    await metric('net_sales', 'SELECT  SUM(total) AS amount\n-- all of them\nFROM shop.orders');
    await metric('NetSales', 'select sum(shop.orders.total) from shop.orders;');
    expect(await conflicts()).toEqual([]);
  });

  test('an alias in brackets names the same metric, a qualifier does not', async () => {
    const { metric, conflicts } = await setup(type);
    await metric('Net sales (ยอดขายสุทธิ)', SALES);
    await metric('ยอดขายสุทธิ', NET);
    await metric('Gross value (GV)', SALES);
    await metric('gv', NET);
    await metric('Orders (online)', SALES);
    await metric('Orders (in store)', NET);
    await metric('Orders', NET);
    expect((await conflicts()).sort()).toEqual([
      ['metric_sql', 'Gross value (GV)', 'gv'],
      ['metric_sql', 'Net sales (ยอดขายสุทธิ)', 'ยอดขายสุทธิ'],
    ]);
  });

  test('another name or another data source is not', async () => {
    const { w, metric, conflicts } = await setup(type);
    const second = await w.source();
    await w.db.update(dataSources).set({ type }).where(eq(dataSources.id, second.id));
    await metric('Net sales', SALES);
    await metric('Net sale', NET);
    await metric('Net-sales', NET, second.id);
    expect(await conflicts()).toEqual([]);
  });
});

type ForeignKey = [table: string, column: string, target: string, targetColumn: string];

const table = (name: string, columns: string[], keys: ForeignKey[]) => ({
  schema: 'shop',
  name,
  kind: 'table' as const,
  comment: null,
  rowEstimate: null,
  columns: columns.map((column) => ({
    name: column,
    dataType: 'text',
    nullable: true,
    comment: null,
  })),
  primaryKey: ['id'],
  foreignKeys: keys
    .filter(([from]) => from === name)
    .map(([, column, target, targetColumn]) => ({
      name: `${name}_${column}_fkey`,
      columns: [column],
      referencedSchema: 'shop',
      referencedTable: target,
      referencedColumns: [targetColumn],
    })),
});

/** Orders, customers and accounts, all allowed, with the given declared keys. */
async function relations(type: (typeof DIALECTS)[number], keys: ForeignKey[] = []) {
  const made = await setup(type);
  const { w, source } = made;
  await source.snapshot(
    [
      table('orders', ['id', 'customer_id', 'payer_id'], keys),
      table('customers', ['id', 'code', 'account_id'], keys),
      table('accounts', ['id'], keys),
    ],
    new Date(Date.now() + 1000),
  );
  await source.allow('orders', 'customers', 'accounts');
  const side = (named: string) => {
    const [name = '', column = ''] = named.split('.');
    return { schema: 'shop', table: name, columns: [column] };
  };
  const relationship = (title: string, from: string, to: string) =>
    write(
      w,
      term(title, {
        type: 'relationship',
        dataSourceId: source.id,
        details: { from: side(from), to: side(to) },
      }),
    );
  return { ...made, relationship };
}

describe.each(DIALECTS)('relationships (%s)', (type) => {
  test('one pair of tables joined through other columns is a conflict', async () => {
    const { relationship, found, source } = await relations(type);
    await relationship('buyer', 'orders.customer_id', 'customers.id');
    await relationship('payer', 'customers.id', 'orders.payer_id');
    expect((await found()).conflicts).toMatchObject([
      {
        reason: 'relationship_columns',
        dataSourceId: source.id,
        differs: {
          joins: expect.arrayContaining([
            ['shop.customers.id = shop.orders.customer_id'],
            ['shop.customers.id = shop.orders.payer_id'],
          ]),
        },
      },
    ]);
  });

  test('the same columns written from the other end, or another pair of tables, is not', async () => {
    const { relationship, conflicts } = await relations(type);
    await relationship('buyer', 'orders.customer_id', 'customers.id');
    await relationship('orders of a customer', 'customers.id', 'orders.customer_id');
    await relationship('account', 'customers.account_id', 'accounts.id');
    expect(await conflicts()).toEqual([]);
  });

  test('two joins the database declares both are not', async () => {
    const { relationship, conflicts } = await relations(type, [
      ['orders', 'customer_id', 'customers', 'id'],
      ['orders', 'payer_id', 'customers', 'id'],
    ]);
    await relationship('buyer', 'orders.customer_id', 'customers.id');
    await relationship('payer', 'orders.payer_id', 'customers.id');
    expect(await conflicts()).toEqual([]);
  });

  test('a declared foreign key with another target is contradicted', async () => {
    const { relationship, found } = await relations(type, [
      ['orders', 'customer_id', 'customers', 'id'],
    ]);
    const item = await relationship('buyer', 'orders.customer_id', 'accounts.id');
    expect((await found()).conflicts).toMatchObject([
      {
        reason: 'foreign_key',
        items: [{ itemId: item.id, title: 'buyer' }],
        differs: {
          declared: ['shop.customers.id = shop.orders.customer_id'],
          joins: [['shop.accounts.id = shop.orders.customer_id']],
        },
      },
    ]);
  });

  test('a key that agrees, from either end, or on another column, is not', async () => {
    const { relationship, conflicts } = await relations(type, [
      ['orders', 'customer_id', 'customers', 'id'],
      ['customers', 'id', 'accounts', 'id'],
    ]);
    await relationship('buyer', 'orders.customer_id', 'customers.id');
    // Written from the side that is referenced, whose own column is a key elsewhere too.
    await relationship('orders of a customer', 'customers.id', 'orders.customer_id');
    await relationship('account', 'customers.account_id', 'accounts.id');
    expect(await conflicts()).toEqual([]);
  });
});

describe('a narrower item with the title of a wider one (K8)', () => {
  test('is listed as overriding it, not as a conflict', async () => {
    const { w, source, metric, found } = await setup();
    const org = await write(w, term('Net sales'), w.people.owner, 'organization');
    const workspace = await write(w, term('net SALES'));
    const wide = await write(w, term('Orders', { type: 'metric' }));
    const narrow = await metric('orders', SALES);
    const own = await write(w, term('Net Sales', { dataSourceId: source.id }));
    const result = await found(w.people.viewer);
    expect(result.conflicts).toEqual([]);
    const over = (by: { id: string }, byTitle: string, item: { id: string }, title: string) => ({
      item: { itemId: by.id, title: byTitle },
      overrides: { itemId: item.id, title },
      dataSourceId: by.id === workspace.id ? null : source.id,
    });
    expect(result.overrides).toHaveLength(4);
    expect(result.overrides).toEqual(
      expect.arrayContaining([
        over(workspace, 'net SALES', org, 'Net sales'),
        over(own, 'Net Sales', org, 'Net sales'),
        over(own, 'Net Sales', workspace, 'net SALES'),
        over(narrow, 'orders', wide, 'Orders'),
      ]),
    );
  });
});

describe('rights and hiding', () => {
  const NAMES = 'select count(c.name) from shop.customers c';

  /** Two metrics that disagree, one of which reads `customers`. */
  async function disagreeing() {
    const made = await setup();
    await made.metric('Net sales', SALES);
    await made.metric('net-sales', NAMES);
    return made;
  }
  const conflict = [['metric_sql', 'Net sales', 'net-sales']];

  test('every role of the workspace is told; others are not', async () => {
    const { w, conflicts } = await disagreeing();
    const { owner, admin, analyst, viewer, orgAdmin } = w.people;
    for (const actor of [owner, admin, analyst, viewer]) {
      expect(await conflicts(actor)).toEqual(conflict);
    }
    expect(await refused(conflicts(orgAdmin))).toBe('403 FORBIDDEN');
    expect(await refused(conflicts(await w.member('member')))).toBe('404 NOT_FOUND');
  });

  test('another workspace and another organization see none of it', async () => {
    const { w, conflicts } = await disagreeing();
    const ask = (actor: typeof w.people.admin, workspaceId: string) =>
      findKnowledgeConflicts(w.deps, actor, workspaceId);

    const elsewhere = await createWorkspace(w.db, w.organization.id);
    expect(await ask(w.people.owner, elsewhere.id)).toEqual({ conflicts: [], overrides: [] });
    const theirs = await w.member('member', 'admin', elsewhere.id);
    expect(await ask(theirs, elsewhere.id)).toEqual({ conflicts: [], overrides: [] });
    expect(await refused(ask(theirs, w.workspaceId))).toBe('404 NOT_FOUND');

    const other = await setup();
    expect(await refused(ask(other.w.people.owner, w.workspaceId))).toBe('404 NOT_FOUND');
    expect(await ask(other.w.people.owner, other.w.workspaceId)).toEqual({
      conflicts: [],
      overrides: [],
    });
    expect(await conflicts()).toEqual(conflict);
  });

  test('a conflict with a hidden item is not mentioned, to anyone', async () => {
    const { w, source, conflicts, found } = await disagreeing();
    await createKnowledge(w.deps, w.people.admin, w.workspaceId, term('NET SALES'));
    await source.allow('orders');
    for (const actor of [w.people.owner, w.people.admin, w.people.analyst, w.people.viewer]) {
      expect(await conflicts(actor)).toEqual([]);
      expect(JSON.stringify(await found(actor))).not.toContain('net-sales');
    }
  });

  test('a declared key to a closed table is not named', async () => {
    const { source, relationship, found } = await relations('postgresql', [
      ['orders', 'customer_id', 'customers', 'id'],
    ]);
    await relationship('buyer', 'orders.customer_id', 'accounts.id');
    await source.allow('orders', 'accounts');
    expect((await found()).conflicts).toEqual([]);
  });

  test('a draft and a deprecated item disagree with nothing', async () => {
    const { w, source, metric, conflicts } = await setup();
    await metric('Net sales', SALES);
    const gone = await metric('net-sales', NET);
    await write(
      w,
      term('net sales!', {
        type: 'metric',
        dataSourceId: source.id,
        details: { sql: NET },
        save: 'draft',
      }),
    );
    await deprecateKnowledge(w.db, w.people.admin, w.workspaceId, gone.id);
    expect(await conflicts()).toEqual([]);
  });
});
