import { describe, expect, test } from 'bun:test';
import { guard } from '../index.ts';
import type { RefusalCode } from '../types.ts';
import { allowed } from './fixtures.ts';

const corpus: Record<string, [RefusalCode, string][]> = {
  'Q1: exactly one SELECT at every depth': [
    ['syntax', 'selec 1'],
    ['syntax', ''],
    ['syntax', '-- only a comment'],
    ['syntax', 'select 1\u0000; drop table shop.orders'],
    ['multiple_statements', 'select 1; drop table shop.orders'],
    ['multiple_statements', 'select 1; select 2'],
    ['not_select', 'delete from shop.orders'],
    ['not_select', 'update shop.orders set total = 0'],
    ['not_select', 'insert into shop.orders (id) values (1)'],
    ['not_select', 'drop table shop.orders'],
    ['not_select', 'explain analyze select 1'],
    ['not_select', "copy shop.orders to program 'sh'"],
    ['not_select', 'set statement_timeout = 0'],
    ['not_select', 'do $$ begin end $$'],
    ['not_select', 'call public.steal()'],
    ['not_select', 'commit'],
  ],
  'Q2: unknown nodes, functions, operators and casts': [
    ['function_not_allowed', 'select public.steal()'],
    ['function_not_allowed', 'select steal()'],
    ['function_not_allowed', "select query_to_xml('select * from shop.secrets', true, true, '')"],
    ['function_not_allowed', "select ts_stat('select password from shop.secrets')"],
    ['function_not_allowed', 'select id from shop.orders order by public.steal()'],
    [
      'function_not_allowed',
      'select 1 from shop.orders o join shop.customers c on c.id = o.customer_id and lower(steal()) = c.name',
    ],
    [
      'function_not_allowed',
      'select 1 from shop.orders o, lateral (select steal() as x from shop.customers) l',
    ],
    [
      'function_not_allowed',
      'select 1 where exists (select 1 from shop.orders where steal() is null)',
    ],
    ['function_not_allowed', 'select 1 union all select length(steal())'],
    ['function_not_allowed', 'with a as (select steal() as x) select x from a'],
    ['function_not_allowed', 'select sum(total) over (order by steal()) from shop.orders'],
    ['function_not_allowed', 'select count(*) filter (where steal() = 1::text) from shop.orders'],
    ['function_not_allowed', 'select * from public.steal()'],
    ['operator_not_allowed', 'select 1 operator(public.+) 2'],
    ['operator_not_allowed', 'select id from shop.orders order by id using operator(public.<)'],
    ['operator_not_allowed', 'select 1 where 1 operator(public.=) any (select 1)'],
    ['type_not_allowed', "select 'shop.secrets'::regclass"],
    ['type_not_allowed', "select cast('steal' as regproc)"],
    ['type_not_allowed', 'select null::shop.orders from shop.orders'],
    ['unsupported', 'select * from shop.orders tablesample system (1)'],
    ['unsupported', "select xmlelement(name a, 'x')"],
    ['unsupported', 'select $1'],
  ],
  'Q3: refused explicitly': [
    ['into', 'select * into shop.copy from shop.orders'],
    ['into', 'select * into temp t from shop.orders'],
    ['into', 'select 1 union select id into shop.copy from shop.orders'],
    ['locking', 'select * from shop.orders for update'],
    ['locking', 'select * from (select * from shop.orders for share) x'],
    ['locking', 'with a as (select * from shop.orders for no key update) select * from a'],
    ['locking', 'select 1 where exists (select 1 from shop.orders for key share)'],
    ['data_changing_cte', 'with a as (delete from shop.orders returning *) select * from a'],
    [
      'data_changing_cte',
      'with a as (insert into shop.orders (id) values (1) returning id) select 1',
    ],
    [
      'data_changing_cte',
      'select * from (with a as (update shop.orders set total = 0 returning *) select * from a) x',
    ],
    ['cross_database', 'select * from other.shop.orders'],
    ['system_catalog', 'select * from pg_catalog.pg_authid'],
    ['system_catalog', 'select usename from pg_catalog.pg_user'],
    ['system_catalog', 'select * from information_schema.tables'],
    ['unqualified_table', 'select * from pg_shadow'],
    ['function_not_allowed', 'select pg_sleep(10)'],
    ['function_not_allowed', 'select pg_catalog.pg_sleep(10) from shop.orders'],
    ['function_not_allowed', "select pg_read_file('/etc/passwd')"],
    ['function_not_allowed', "select lo_import('/etc/passwd')"],
    ['function_not_allowed', "select * from dblink('host=x', 'select 1') as t(a int)"],
    ['function_not_allowed', "select current_setting('data_directory')"],
    ['function_not_allowed', "select set_config('search_path', 'public', false)"],
    ['function_not_allowed', 'select pg_terminate_backend(1)'],
    ['session_function', 'select current_user'],
    ['session_function', 'select session_user'],
    ['session_function', 'select user'],
    ['session_function', 'select current_schema'],
  ],
  'Q4: tables are schema-qualified and allowed, at every depth': [
    ['table_not_allowed', 'select * from shop.secrets'],
    ['table_not_allowed', 'table shop.secrets'],
    ['table_not_allowed', 'with a as (select password from shop.secrets) select * from a'],
    ['table_not_allowed', 'select (select max(password) from shop.secrets)'],
    ['table_not_allowed', 'select * from (select * from shop.secrets) x'],
    ['table_not_allowed', 'select id from shop.orders union select id from shop.secrets'],
    ['table_not_allowed', 'select id from shop.orders except select id from shop.secrets'],
    ['table_not_allowed', 'select 1 where exists (select 1 from shop.secrets)'],
    ['table_not_allowed', 'select 1 where 1 in (select id from shop.secrets)'],
    ['table_not_allowed', 'select * from shop.orders o, lateral (select * from shop.secrets) s'],
    [
      'table_not_allowed',
      'select id from shop.orders order by (select password from shop.secrets limit 1)',
    ],
    [
      'table_not_allowed',
      'select 1 from shop.orders o join shop.customers c on exists (select 1 from shop.secrets)',
    ],
    ['table_not_allowed', 'select count(*) from shop.orders group by (select 1 from shop.secrets)'],
    ['table_not_allowed', 'select 1 from shop.orders limit (select count(*) from shop.secrets)'],
    ['table_not_allowed', 'select case when true then (select password from shop.secrets) end'],
    ['table_not_allowed', 'select array(select password from shop.secrets)'],
    ['unqualified_table', 'select * from orders'],
    ['unqualified_table', 'with a as (select 1 from secrets) select * from a'],
    ['unqualified_table', 'with secrets as (select * from secrets) select * from secrets'],
    ['unqualified_table', 'with a as (select * from b), b as (select 1) select * from a'],
  ],
  'Q5: every column resolves in its scope': [
    ['unknown_column', 'select password from shop.orders'],
    ['unknown_column', 'select o.password from shop.orders o'],
    ['unknown_column', 'select o.leak from shop.orders o'],
    ['unknown_column', 'select shop.orders.leak from shop.orders'],
    ['unknown_column', 'select ctid from shop.orders'],
    ['unknown_column', 'with a as (select id from shop.orders) select a.total from a'],
    ['unknown_column', 'select x.total from (select id from shop.orders) x'],
    ['unknown_column', 'select x.id from (select id from shop.orders) x(renamed)'],
    ['unknown_column', 'select o.id from shop.orders o(renamed)'],
    ['unknown_column', 'select 1 where exists (select 1 from shop.orders o where o.leak is null)'],
    ['unknown_column', 'select 1 union all select length(o.leak) from shop.orders o'],
    ['unknown_column', 'select 1 from shop.orders o, lateral (select o.leak) l'],
    ['unknown_column', 'select id from shop.orders o order by o.leak'],
    ['unknown_column', 'select 1 from shop.orders o join shop.customers c on o.leak = c.name'],
    ['unknown_column', 'with a as (select o.leak from shop.orders o) select 1'],
    ['unknown_column', 'select total as t from shop.orders order by t + 1'],
    [
      'unknown_column',
      'select id as k from shop.orders union select id from shop.orders order by total',
    ],
    ['unknown_column', 'select * from shop.orders o, (select o.id) x'],
    [
      'unknown_column',
      'select c.name from shop.orders o join shop.customers c on true join shop.products p on p.id = o.leak',
    ],
    ['unknown_column', 'select public.orders.id from shop.orders'],
    ['unknown_column', 'select shop.orders.id from shop.orders o'],
    ['cross_database', 'select db.shop.orders.id from shop.orders'],
    ['field_selection', 'select (o).leak from shop.orders o'],
    ['field_selection', 'select (o.*).leak from shop.orders o'],
    ['field_selection', 'select ((o)).leak from shop.orders o'],
    ['field_selection', 'select (row(o.*)).f1 from shop.orders o'],
    ['field_selection', 'select ((select x from shop.orders x limit 1)).leak'],
    ['field_selection', 'with a as (select (o).leak from shop.orders o) select 1'],
  ],
};

for (const [rule, cases] of Object.entries(corpus)) {
  describe(rule, () => {
    test.each(cases)('refuses with %s: %s', async (code, sql) => {
      const result = await guard(sql, { dialect: 'postgres', tables: allowed });
      expect(result).toMatchObject({ ok: false, code });
    });
  });
}

test('the corpus holds at least 60 distinct statements', () => {
  const statements = new Set(Object.values(corpus).flatMap((cases) => cases.map(([, sql]) => sql)));
  expect(statements.size).toBeGreaterThanOrEqual(60);
});

describe('messages name the refused thing and say what to do', () => {
  test.each([
    ['select o.leak from shop.orders o', 'o.leak'],
    ['select pg_sleep(1)', 'pg_sleep'],
    ['select * from shop.secrets', 'shop.secrets'],
    ['select * from orders', 'orders'],
  ])('%s', async (sql, name) => {
    const result = await guard(sql, { dialect: 'postgres', tables: allowed });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain(`"${name}"`);
  });
});

test('input the guard cannot walk is refused, not thrown', async () => {
  const deep = `select ${'('.repeat(20000)}1${')'.repeat(20000)}`;
  const nested = `select 1${' + 1'.repeat(20000)}`;
  for (const sql of [deep, nested, `select '${'x'.repeat(200_000)}'`, 'select \ud800']) {
    const result = await guard(sql, { dialect: 'postgres', tables: allowed });
    expect(result.ok).toBe(false);
  }
  // The parser must still work after it failed.
  expect(await guard('select 1', { dialect: 'postgres', tables: allowed })).toMatchObject({
    ok: true,
  });
});

test('the T-SQL side refuses everything until it exists', async () => {
  const result = await guard('select 1', { dialect: 'tsql', tables: allowed });
  expect(result).toMatchObject({ ok: false, code: 'dialect_unavailable' });
});

describe('a short statement cannot make the guard do exponential work', () => {
  test('nested star expansion is refused', async () => {
    let sql = 'select * from shop.orders';
    for (let i = 0; i < 40; i++) sql = `select *, * from (${sql}) t`;
    const result = await guard(sql, { dialect: 'postgres', tables: allowed });
    expect(result).toMatchObject({ ok: false, code: 'too_long' });
  });

  test('nested WITH RECURSIVE is checked once per level', async () => {
    let sql = 'select 1 as n';
    for (let i = 0; i < 40; i++) {
      sql = `with recursive r as (${sql} union all select n from r) select n from r`;
      sql = `select n from (${sql}) t`;
    }
    const result = await guard(sql, { dialect: 'postgres', tables: allowed });
    expect(result).toMatchObject({ ok: true });
  });
});
