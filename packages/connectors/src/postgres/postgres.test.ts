import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createConnector } from '../index.ts';
import type { ConnectorSettings, WritePrivilege } from '../types.ts';
import { createPostgresFixture } from './testing.ts';

const network = { allow: ['127.0.0.1'] };
let fixture: Awaited<ReturnType<typeof createPostgresFixture>>;

beforeAll(async () => {
  fixture = await createPostgresFixture();
}, 60_000);
afterAll(() => fixture?.drop(), 60_000);

const connect = (settings: ConnectorSettings) =>
  createConnector('postgresql', settings, { network });

const rowCount = async () =>
  (await fixture.admin.query('select count(*)::int as n from shop.customers')).rows[0].n;

describe('write privileges', () => {
  const cases: [string, string[], string, Partial<WritePrivilege>][] = [
    ['superuser', [], 'superuser', { kind: 'superuser' }],
    [
      'membership of pg_write_all_data',
      ['grant pg_write_all_data to {role}'],
      '',
      { kind: 'role_membership', privilege: 'pg_write_all_data' },
    ],
    [
      'a role it can set but does not inherit',
      ['grant pg_write_all_data to {role} with inherit false'],
      '',
      { kind: 'role_membership', privilege: 'pg_write_all_data' },
    ],
    ...['insert', 'update', 'delete', 'truncate'].map(
      (privilege): [string, string[], string, Partial<WritePrivilege>] => [
        `${privilege} on a table`,
        [`grant ${privilege} on shop.customers to {role}`],
        '',
        { kind: 'table_grant', privilege: privilege.toUpperCase(), object: 'shop.customers' },
      ],
    ),
    [
      'update of one column',
      ['grant update (name) on shop.customers to {role}'],
      '',
      { kind: 'table_grant', privilege: 'UPDATE', object: 'shop.customers' },
    ],
    [
      'create in a schema',
      ['grant create on schema shop to {role}'],
      '',
      { kind: 'schema_create', privilege: 'CREATE', object: 'shop' },
    ],
    [
      'create in the database',
      [`grant create on database {database} to {role}`],
      '',
      { kind: 'database_create', privilege: 'CREATE' },
    ],
    ['role create', [], 'createrole', { kind: 'role_create', privilege: 'CREATEROLE' }],
    ['database create', [], 'createdb', { kind: 'database_create', privilege: 'CREATEDB' }],
  ];

  test.each(cases)('finds %s', async (_, grants, attributes, expected) => {
    const settings = await fixture.login(
      grants.map((grant) => grant.replace('{database}', fixture.name)),
      attributes,
    );
    const connector = connect(settings);
    const report = await connector.testConnection();
    expect(report.canWrite).toBe(true);
    expect(report.writePrivileges).toContainEqual(expect.objectContaining(expected));
  });

  test('allows TEMP, which every role has through PUBLIC', async () => {
    const report = await connect(await fixture.reader()).testConnection();
    expect(report.writePrivileges).toEqual([]);
  });
});

describe('writing through the connector', () => {
  test.each([
    'insert into shop.customers values (3, $$Cy$$)',
    'delete from shop.customers',
    'commit; delete from shop.customers',
  ])('fails with a credential that can write: %s', async (statement) => {
    await expect(connect(fixture.settings).runQuery(statement)).rejects.toMatchObject({
      code: 'write_capable',
    });
    expect(await rowCount()).toBe(2);
  });

  // These two pass the privilege check, so the read-only transaction is what stops them.
  test('fails through a function that runs with its owner rights', async () => {
    await fixture.admin.query(`
      create function shop.add_customer() returns int language sql security definer
      as 'insert into shop.customers values (3, ''Cy'') returning id'`);
    const connector = connect(await fixture.reader());
    await expect(connector.runQuery('select shop.add_customer()')).rejects.toMatchObject({
      code: 'read_only',
    });
    expect(await rowCount()).toBe(2);
  });

  test('cannot leave the read-only transaction', async () => {
    const connector = connect(await fixture.reader());
    for (const statement of [
      'create temp table scratch (a int)',
      'do $$ begin set transaction read write; create temp table scratch (a int); end $$',
    ]) {
      await expect(connector.runQuery(statement)).rejects.toMatchObject({
        code: expect.stringMatching(/read_only|query_failed/),
      });
    }
    await expect(
      connector.runQuery('commit; create temp table scratch (a int)'),
    ).rejects.toMatchObject({ code: 'query_failed' });
  });
});

test('runs with search_path set to pg_catalog', async () => {
  const connector = connect(await fixture.reader());
  const result = await connector.runQuery("select current_setting('search_path') as path");
  expect(result.rows).toEqual([['pg_catalog']]);
});

test('reads a backslash literal as the guard does, whatever the role defaults to', async () => {
  const settings = await fixture.reader();
  await fixture.admin.query(`alter role ${settings.user} set standard_conforming_strings = off`);
  const result = await connect(settings).runQuery(
    `select current_setting('standard_conforming_strings'), 'a\\b'`,
  );
  expect(result.rows).toEqual([['on', 'a\\b']]);
});

test('reports a foreign table as such', async () => {
  await fixture.admin.query(`
    create foreign data wrapper dpc_wrapper;
    create server dpc_server foreign data wrapper dpc_wrapper;
    create foreign table shop.remote (a int) server dpc_server;`);
  const connector = connect(await fixture.reader());
  const objects = await connector.readSchema();
  expect(objects.find(({ name }) => name === 'remote')?.kind).toBe('foreign_table');
});

test('normalises the remaining types', async () => {
  const connector = connect(await fixture.reader());
  const result = await connector.runQuery(`select
    'NaN'::float8, 1.5::float8, '\\x0102'::bytea, '{"big": 9007199254740993}'::jsonb,
    '2024-01-02 03:04:05.5+07'::timestamptz, array[1, 2]`);
  expect(result.rows).toEqual([
    ['NaN', 1.5, 'AQI=', '{"big": 9007199254740993}', '2024-01-01T20:04:05.5+00:00', '{1,2}'],
  ]);
});

describe('TLS', () => {
  test('is verified by default, so a server without it is refused', async () => {
    const { tls: _, ...settings } = await fixture.reader();
    await expect(connect(settings).testConnection()).rejects.toMatchObject({ code: 'tls_failed' });
  });
});
