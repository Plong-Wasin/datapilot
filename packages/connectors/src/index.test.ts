import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { type ConnectorType, connectorTypes, createConnector } from './index.ts';
import { createPostgresFixture } from './postgres/testing.ts';
import { createSqlServerFixture } from './sqlserver/testing.ts';
import type { Connector, ConnectorSettings, QueryOptions } from './types.ts';

const network = { allow: ['127.0.0.1', '::1'] };

interface Fixture {
  settings: ConnectorSettings;
  reader(): Promise<ConnectorSettings>;
  running(): Promise<number>;
  drop(): Promise<void>;
}

/** What differs between the dialects; every assertion below is shared. */
const databases: Record<
  ConnectorType,
  { fixture: () => Promise<Fixture>; slow: string; endless: string; wide: string; huge: string }
> = {
  postgresql: {
    fixture: createPostgresFixture,
    slow: 'select pg_sleep(30)',
    endless: 'select generate_series(1, 100000000) as n',
    wide: "select repeat('x', 1000) as s, generate_series(1, 100000000) as n",
    huge: "select repeat('x', 20000000) as s",
  },
  sqlserver: {
    fixture: createSqlServerFixture,
    slow: "waitfor delay '00:00:30'",
    endless: 'select 1 as n from sys.all_objects a, sys.all_objects b, sys.all_objects c',
    wide: `select replicate('x', 1000) as s
      from sys.all_objects a, sys.all_objects b, sys.all_objects c`,
    huge: "select replicate(cast('x' as varchar(max)), 20000000) as s",
  },
};

/** The server may take a moment to drop a statement whose client has gone. */
async function settled(fixture: Fixture): Promise<number> {
  let running = await fixture.running();
  for (let i = 0; running > 0 && i < 40; i++) {
    await Bun.sleep(50);
    running = await fixture.running();
  }
  return running;
}

describe.each(connectorTypes)('%s connector contract', (type) => {
  const database = databases[type];
  let fixture: Fixture;
  let reader: ConnectorSettings;
  let connector: Connector;

  beforeAll(async () => {
    fixture = await database.fixture();
    reader = await fixture.reader();
    connector = createConnector(type, reader, { network });
  }, 60_000);
  afterAll(async () => {
    await connector?.close();
    await fixture?.drop();
  }, 60_000);

  const query = (text: string, options?: QueryOptions) => connector.runQuery(text, options);

  test('the connection test passes a read-only login', async () => {
    const report = await connector.testConnection();
    expect(report.writePrivileges).toEqual([]);
    expect(report.canWrite).toBe(false);
    expect(report.serverVersion).toMatch(/^\d+/);
  });

  test('reads tables, views, columns, keys, comments and row estimates', async () => {
    const objects = await connector.readSchema();
    const shop = objects.filter((object) => object.schema === 'shop');
    expect(shop.map(({ name, kind }) => [name, kind])).toEqual([
      ['big_orders', 'view'],
      ['customers', 'table'],
      ['orders', 'table'],
    ]);
    const [, customers, orders] = shop;
    expect(customers).toMatchObject({ comment: 'People who buy', rowEstimate: 2 });
    expect(customers?.columns).toEqual([
      expect.objectContaining({ name: 'id', nullable: false, comment: null }),
      expect.objectContaining({ name: 'name', nullable: false, comment: 'Full name' }),
    ]);
    expect(customers?.primaryKey).toEqual(['id']);
    expect(orders?.foreignKeys).toEqual([
      {
        name: expect.any(String),
        columns: ['customer_id'],
        referencedSchema: 'shop',
        referencedTable: 'customers',
        referencedColumns: ['id'],
      },
    ]);
  });

  test('normalises values and keeps every digit and microsecond', async () => {
    const result = await query(
      'select id, total, placed, at, paid, customer_id, null as nothing from shop.orders',
    );
    expect(result.columns.slice(0, 6)).toEqual([
      { name: 'id', type: 'bigint' },
      { name: 'total', type: 'decimal' },
      { name: 'placed', type: 'date' },
      { name: 'at', type: 'timestamp' },
      { name: 'paid', type: 'boolean' },
      { name: 'customer_id', type: 'integer' },
    ]);
    expect(result.rows).toEqual([
      [
        '9007199254740993',
        '12345678901234567890.1234',
        '2024-03-01',
        '2024-03-01T10:20:30.123456',
        true,
        1,
        null,
      ],
    ]);
    expect(result.truncated).toBe(false);
  });

  test('keeps columns that share a name, and names those of an empty result', async () => {
    const doubled = await query('select id, id from shop.customers where id = 1');
    expect(doubled.rows).toEqual([[1, 1]]);
    const empty = await query('select id from shop.customers where id < 0');
    expect(empty.columns).toEqual([{ name: 'id', type: 'integer' }]);
    expect(empty.rows).toEqual([]);
  });

  test('reads a double-quoted name as an identifier', async () => {
    const result = await query('select "name" from shop.customers where id = 1');
    expect(result.rows).toEqual([['Ann']]);
  });

  test('the row cap stops the query', async () => {
    const result = await query(database.endless, { maxRows: 100 });
    expect(result.rows).toHaveLength(100);
    expect(result.truncated).toBe(true);
    expect(await settled(fixture)).toBe(0);
  }, 30_000);

  test('a result of exactly the row cap is not truncated', async () => {
    const result = await query('select id from shop.customers', { maxRows: 2 });
    expect(result.rows).toHaveLength(2);
    expect(result.truncated).toBe(false);
  });

  test('the byte cap stops the query', async () => {
    const result = await query(database.wide, { maxRows: 1_000_000, maxBytes: 50_000 });
    expect(result.truncated).toBe(true);
    expect(result.rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(result.rows).length).toBeLessThan(51_000);
    expect(await settled(fixture)).toBe(0);
  }, 30_000);

  test('the byte cap stops one huge value before it has all arrived', async () => {
    const result = await query(database.huge, { maxBytes: 1000 });
    expect(result).toMatchObject({ rows: [], truncated: true });
    expect(await settled(fixture)).toBe(0);
  }, 30_000);

  test('the timeout stops the query', async () => {
    const started = Date.now();
    await expect(query(database.slow, { timeoutMs: 1500 })).rejects.toMatchObject({
      code: 'timeout',
    });
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await settled(fixture)).toBe(0);
  }, 30_000);

  test('abort stops the running statement', async () => {
    const controller = new AbortController();
    const running = query(database.slow, { signal: controller.signal });
    // Bun's `expect().rejects` blocks until settled, so the outcome is caught instead.
    const outcome = running.catch((error) => error);
    while ((await fixture.running()) === 0) await Bun.sleep(20);
    controller.abort();
    expect(await outcome).toMatchObject({ code: 'cancelled' });
    expect(await settled(fixture)).toBe(0);
  }, 30_000);

  test('close stops what is running and refuses further use', async () => {
    const closing = createConnector(type, reader, { network });
    const running = closing.runQuery(database.slow);
    const outcome = running.catch((error) => error);
    while ((await fixture.running()) === 0) await Bun.sleep(20);
    await closing.close();
    expect(await outcome).toMatchObject({ code: 'closed' });
    expect(await settled(fixture)).toBe(0);
    await expect(closing.testConnection()).rejects.toMatchObject({ code: 'closed' });
  }, 30_000);

  test('a wrong password error holds no password, user or connection string', async () => {
    const wrong = createConnector(type, { ...reader, password: 'wrong-Secret_123' }, { network });
    const error = await wrong.testConnection().catch((caught: Error) => caught);
    expect(error).toMatchObject({ code: 'auth_failed' });
    const everything = Bun.inspect(error) + JSON.stringify(error);
    for (const secret of ['wrong-Secret_123', reader.user, reader.database, '://']) {
      expect(everything).not.toContain(secret);
    }
  });

  test('a rejected query is reported without the server text', async () => {
    const error = await query('select nope_column from shop.customers').catch((caught) => caught);
    expect(error).toMatchObject({ code: 'query_failed' });
    expect(error.message).not.toContain('nope_column');
  });

  test('an address is refused unless the operator allows it', async () => {
    const strict = createConnector(type, reader);
    for (const run of [
      () => strict.testConnection(),
      () => strict.readSchema(),
      () => strict.runQuery('select 1'),
    ]) {
      await expect(run()).rejects.toMatchObject({ code: 'address_refused' });
    }
  });

  test('the checked address is dialled, not one the name resolves to later', async () => {
    let lookups = 0;
    const named = createConnector(
      type,
      { ...reader, host: 'customer-db.invalid' },
      {
        network: {
          allow: ['127.0.0.1'],
          lookup: async () => {
            lookups++;
            return [{ address: '127.0.0.1' }];
          },
        },
      },
    );
    await expect(named.testConnection()).resolves.toMatchObject({ canWrite: false });
    expect(lookups).toBe(1);
  });
});
