import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createConnector } from '../index.ts';
import type { ConnectorSettings, WritePrivilege } from '../types.ts';
import { createSqlServerFixture } from './testing.ts';

const network = { allow: ['127.0.0.1'] };
let fixture: Awaited<ReturnType<typeof createSqlServerFixture>>;

beforeAll(async () => {
  fixture = await createSqlServerFixture();
}, 60_000);
afterAll(() => fixture?.drop(), 60_000);

const connect = (settings: ConnectorSettings) =>
  createConnector('sqlserver', settings, { network });

const rowCount = async () =>
  (await fixture.run('select count(*) as n from shop.customers')).recordset[0]?.n;

describe('write privileges', () => {
  const cases: [string, string[], Partial<WritePrivilege>][] = [
    [
      'sysadmin',
      ['server: alter server role sysadmin add member {user}'],
      { kind: 'superuser', privilege: 'sysadmin' },
    ],
    [
      'the server role dbcreator',
      ['server: alter server role dbcreator add member {user}'],
      { kind: 'role_membership', privilege: 'dbcreator' },
    ],
    [
      'the database role db_datawriter',
      ['alter role db_datawriter add member {user}'],
      { kind: 'role_membership', privilege: 'db_datawriter' },
    ],
    [
      'the database role db_owner',
      ['alter role db_owner add member {user}'],
      { kind: 'role_membership', privilege: 'db_owner' },
    ],
    ...['insert', 'update', 'delete', 'alter', 'control'].map(
      (privilege): [string, string[], Partial<WritePrivilege>] => [
        `${privilege} on a table`,
        [`grant ${privilege} on shop.customers to {user}`],
        { privilege: privilege.toUpperCase(), object: 'shop.customers' },
      ],
    ),
    [
      'update of one column',
      ['grant update on shop.customers (name) to {user}'],
      { kind: 'table_grant', privilege: 'UPDATE', object: 'shop.customers' },
    ],
    [
      'insert on a schema',
      ['grant insert on schema::shop to {user}'],
      { kind: 'table_grant', privilege: 'INSERT' },
    ],
    [
      'create schema',
      ['grant create schema to {user}'],
      { kind: 'schema_create', privilege: 'CREATE SCHEMA' },
    ],
    [
      'create table',
      ['grant create table to {user}'],
      { kind: 'schema_create', privilege: 'CREATE TABLE' },
    ],
    [
      'create role',
      ['grant create role to {user}'],
      { kind: 'role_create', privilege: 'CREATE ROLE' },
    ],
    [
      'create any database',
      ['server: grant create any database to {user}'],
      { kind: 'database_create', privilege: 'CREATE ANY DATABASE' },
    ],
    [
      'execute as another user',
      ['create user other_user without login', 'grant impersonate on user::other_user to {user}'],
      { kind: 'impersonate', object: 'other_user' },
    ],
  ];

  /** A new table per case, so that no case sees what another granted. */
  const table = async (name: string) => {
    await fixture.run(`create table shop.${name} (id int, note nvarchar(20))`);
    return `shop.${name}`;
  };

  const indirect: [string, (user: string) => string[], Partial<WritePrivilege>][] = [
    [
      'a grant to a user-defined role',
      (user) => [
        `create role writers_${user}`,
        `alter role writers_${user} add member ${user}`,
        `grant insert on shop.via_role to writers_${user}`,
      ],
      { kind: 'table_grant', privilege: 'INSERT', object: 'shop.via_role' },
    ],
    [
      'a column grant to a role inside a role, with grant option',
      (user) => [
        `create role outer_${user}`,
        `create role inner_${user}`,
        `alter role inner_${user} add member outer_${user}`,
        `alter role outer_${user} add member ${user}`,
        `grant update on shop.via_nested (note) to inner_${user} with grant option`,
      ],
      { kind: 'table_grant', privilege: 'UPDATE', object: 'shop.via_nested' },
    ],
    [
      'ownership of a table',
      (user) => [`alter authorization on shop.owned to ${user}`],
      { kind: 'table_grant', object: 'shop.owned' },
    ],
    [
      'ownership of a table through a role',
      (user) => [
        `create role owners_${user}`,
        `alter role owners_${user} add member ${user}`,
        `alter authorization on shop.role_owned to owners_${user}`,
      ],
      { kind: 'table_grant', object: 'shop.role_owned' },
    ],
    [
      'ownership of a schema',
      (user) => [
        `exec('create schema own_${user} authorization ${user}')`,
        `create table own_${user}.t (id int)`,
      ],
      { kind: 'table_grant' },
    ],
  ];

  test.each(indirect)(
    'finds %s',
    async (_, statements, expected) => {
      if (expected.object) await table(expected.object.slice('shop.'.length));
      const settings = await fixture.login();
      for (const statement of statements(settings.user)) await fixture.run(statement);
      const report = await connect(settings).testConnection();
      expect(report.canWrite).toBe(true);
      expect(report.writePrivileges).toContainEqual(expect.objectContaining(expected));
    },
    30_000,
  );

  test.each(['impersonate', 'control', 'alter'])(
    'finds %s on another server login',
    async (permission) => {
      const settings = await fixture.login();
      const other = `${settings.user}_other`;
      await fixture.onServer(`create login ${other} with password = 'Reader_pass1'`);
      try {
        await fixture.onServer(`grant ${permission} on login::${other} to ${settings.user}`);
        const report = await connect(settings).testConnection();
        expect(report.writePrivileges).toContainEqual({
          kind: 'impersonate',
          privilege: permission.toUpperCase(),
          object: other,
        });
      } finally {
        await fixture.onServer(`revoke ${permission} on login::${other} to ${settings.user}`);
        await fixture.onServer(`drop login ${other}`);
      }
    },
    30_000,
  );

  test('finds a grant to public', async () => {
    const name = await table('open_to_all');
    const settings = await fixture.reader();
    await fixture.run(`grant delete on ${name} to public`);
    try {
      const report = await connect(settings).testConnection();
      expect(report.writePrivileges).toEqual([
        { kind: 'table_grant', privilege: 'DELETE', object: name },
      ]);
    } finally {
      await fixture.run(`drop table ${name}`);
    }
  });

  test.each(cases)(
    'finds %s',
    async (_, grants, expected) => {
      const report = await connect(await fixture.login(grants)).testConnection();
      expect(report.canWrite).toBe(true);
      expect(report.writePrivileges).toContainEqual(expect.objectContaining(expected));
    },
    30_000,
  );

  test('passes a member of db_datareader', async () => {
    const settings = await fixture.login(['alter role db_datareader add member {user}']);
    const report = await connect(settings).testConnection();
    expect(report.writePrivileges).toEqual([]);
  });
});

describe('writing through the connector', () => {
  test.each([
    "insert into shop.customers values (3, 'Cy')",
    'delete from shop.customers',
    'commit; delete from shop.customers',
  ])('fails with a credential that can write: %s', async (statement) => {
    await expect(connect(fixture.settings).runQuery(statement)).rejects.toMatchObject({
      code: 'write_capable',
    });
    expect(await rowCount()).toBe(2);
  });

  // This one passes the privilege check, so the rollback is what undoes it.
  test('is rolled back when a procedure writes for a read-only login', async () => {
    await fixture.run(`create procedure shop.add_customer as
      insert into shop.customers values (3, 'Cy'); select 1 as done;`);
    const settings = await fixture.login(['grant execute on shop.add_customer to {user}']);
    const result = await connect(settings).runQuery('exec shop.add_customer');
    expect(result.rows).toEqual([[1]]);
    expect(await rowCount()).toBe(2);
  });
});

test('two result sets are an error, not the first of them', async () => {
  const connector = connect(await fixture.reader());
  await expect(connector.runQuery('select 1 as a; select 2 as b')).rejects.toMatchObject({
    code: 'query_failed',
  });
});

test('reports a synonym as such', async () => {
  await fixture.run('create synonym shop.people for shop.customers');
  const objects = await connect(await fixture.reader()).readSchema();
  expect(objects.find(({ name }) => name === 'people')).toMatchObject({
    kind: 'synonym',
    columns: [],
  });
});

test('keeps every digit of decimal, money and sql_variant values', async () => {
  const connector = connect(await fixture.reader());
  const result = await connector.runQuery(`select
    cast(-99999999999999999999.999999999999999999 as decimal(38, 18)),
    cast(-922337203685477.5808 as money),
    cast(214748.3647 as smallmoney),
    cast(0.5 as decimal(3, 2)),
    cast(cast(12345678901234567.89 as decimal(19, 2)) as sql_variant),
    cast(cast(-1.5 as money) as sql_variant),
    cast(null as decimal(10, 2)),
    cast('2024-01-02 03:04:05.1234567 +07:00' as datetimeoffset(7)),
    cast('23:59:59.9999999' as time(7)),
    cast(0x0102 as varbinary(8))`);
  expect(result.rows).toEqual([
    [
      '-99999999999999999999.999999999999999999',
      '-922337203685477.5808',
      '214748.3647',
      '0.50',
      '12345678901234567.89',
      '-1.5000',
      null,
      '2024-01-01T20:04:05.1234567+00:00',
      '23:59:59.9999999',
      'AQI=',
    ],
  ]);
});

test('verifies the certificate by default', async () => {
  const { tls: _, ...settings } = await fixture.reader();
  await expect(connect(settings).testConnection()).rejects.toMatchObject({ code: 'tls_failed' });
});

test('a statement runs with the session settings the guard parsed it under', async () => {
  const connector = connect(await fixture.reader());
  const result = await connector.runQuery(
    "select sessionproperty('QUOTED_IDENTIFIER') as q, sessionproperty('ANSI_NULLS') as a",
  );
  expect(result.rows).toEqual([[1, 1]]);
});
