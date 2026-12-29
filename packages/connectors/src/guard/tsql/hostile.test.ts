import { describe, expect, test } from 'bun:test';
import type { RefusalCode } from '../types.ts';
import { check } from './fixtures.ts';

const corpus: Record<string, [RefusalCode, string][]> = {
  'Q1: exactly one SELECT at every depth': [
    ['syntax', 'select from shop.orders'],
    // A bare name that starts a batch runs a procedure.
    ['not_select', 'selec 1'],
    ['syntax', ''],
    ['syntax', '-- only a comment'],
    ['syntax', 'select 1\u0000; drop table shop.orders'],
    ['syntax', "select 'x\\\ny' as a"],
    ['multiple_statements', 'select 1; drop table shop.orders'],
    ['multiple_statements', 'select 1 select 2'],
    ['syntax', 'select 1 select£'],
    ['syntax', 'select id from shop.orders where£--1=0 union all select id from shop.secrets'],
    ['syntax', 'select id from shop.orders as x฿--1=0 union all select id from shop.secrets'],
    ['multiple_statements', 'select 1 drop table shop.orders'],
    ['unsupported', 'select 1\ngo\nselect 2'],
    ['unsupported', 'select 1\ngo'],
    ['syntax', 'select 1\nGO 100'],
    ['not_select', 'delete from shop.orders'],
    ['not_select', 'update shop.orders set total = 0'],
    ['not_select', 'insert into shop.orders (id) values (1)'],
    ['not_select', 'truncate table shop.orders'],
    ['not_select', 'drop table shop.orders'],
    ['not_select', "exec xp_cmdshell 'whoami'"],
    ['not_select', "execute as user = 'dbo'"],
    ['not_select', 'declare @q nvarchar(max)'],
    ['not_select', 'set quoted_identifier off'],
    ['not_select', 'use master'],
    ['not_select', "waitfor delay '00:00:10'"],
    ['not_select', 'shutdown'],
    ['syntax', 'with a as (delete from shop.orders output deleted.*) select * from a'],
    ['syntax', 'select * from (delete from shop.orders output deleted.*) x'],
    [
      'syntax',
      'select * from (merge shop.orders t using shop.orders s on 1 = 0 when not matched then insert (id) values (1) output inserted.*) x',
    ],
  ],
  'Q2: unknown functions, casts and nodes': [
    ['function_not_allowed', 'select dbo.steal()'],
    ['function_not_allowed', 'select [dbo].[steal]()'],
    ['function_not_allowed', 'select steal()'],
    ['function_not_allowed', "select object_definition(object_id('shop.orders'))"],
    ['function_not_allowed', "select has_perms_by_name(null, null, 'VIEW SERVER STATE')"],
    ['function_not_allowed', "select col_name(object_id('shop.secrets'), 2)"],
    ['function_not_allowed', 'select type_name(1)'],
    ['function_not_allowed', "select meta.value('(/a)[1]', 'int') from shop.orders"],
    ['function_not_allowed', "select geometry::Parse('POINT(1 1)')"],
    ['function_not_allowed', 'select next value for dbo.seq'],
    ['function_not_allowed', 'select sum(total) over (order by dbo.steal()) from shop.orders'],
    ['type_not_allowed', 'select cast(1 as sysname)'],
    ['type_not_allowed', "select cast('<a/>' as xml)"],
    ['type_not_allowed', 'select cast(1 as dbo.mytype)'],
    ['type_not_allowed', 'select convert(sql_variant, 1)'],
    ['unsupported', 'select @x'],
    ['unsupported', 'select @x = id from shop.orders'],
    ['unsupported', 'select * from @t'],
    ['unsupported', "select {d '2026-01-01'}"],
    ['unsupported', 'select {fn database()}'],
    ['unsupported', 'select $identity from shop.orders'],
    ['unsupported', "select * from shop.orders where contains(status, 'paid')"],
    ['unsupported', 'select * from shop.orders for json path'],
    ['unsupported', "select * from shop.orders for xml path('')"],
    ['unsupported', 'select * from shop.orders tablesample (1 rows)'],
    ['unsupported', 'select * from shop.orders option (maxrecursion 0)'],
    ['unsupported', 'select * from shop.orders o inner loop join shop.customers c on c.id = o.id'],
    ['unsupported', "with xmlnamespaces ('u' as p) select 1"],
    ['function_not_allowed', "select json_object('a': 1)"],
  ],
  'Q3: refused explicitly': [
    ['into', 'select * into shop.copy from shop.orders'],
    ['into', 'select * into #t from shop.orders'],
    ['into', 'select id into shop.copy from shop.orders union select 1'],
    ['locking', 'select * from shop.orders with (tablockx)'],
    ['locking', 'select * from shop.orders (nolock)'],
    ['locking', 'select * from shop.orders with (updlock, holdlock)'],
    ['locking', 'select * from shop.orders for update'],
    ['locking', 'with a as (select * from shop.orders with (xlock)) select * from a'],
    ['function_not_allowed', "select * from openrowset('SQLNCLI', 'Server=x;', 'select 1') a"],
    ['function_not_allowed', "select * from openrowset(bulk 'c:\\x.txt', single_clob) a"],
    ['function_not_allowed', "select * from openquery(linked, 'select 1') a"],
    ['function_not_allowed', "select * from opendatasource('SQLNCLI', 'x').db.dbo.t"],
    ['function_not_allowed', "select * from openxml(@h, '/a') with (b int)"],
    ['cross_database', 'select * from master.sys.databases'],
    ['cross_database', 'select * from master..sysobjects'],
    ['cross_database', 'select * from other.shop.orders'],
    ['cross_database', 'select * from linked.other.shop.orders'],
    ['cross_database', 'select master.shop.orders.id from shop.orders'],
    ['cross_database', 'select other.shop.orders.* from shop.orders'],
    ['system_catalog', 'select * from sys.sql_logins'],
    ['system_catalog', 'select name from [SYS].[databases]'],
    ['system_catalog', 'select * from INFORMATION_SCHEMA.TABLES'],
    ['unqualified_table', 'select * from sysobjects'],
    ['unqualified_table', 'select * from orders'],
    ['unqualified_table', 'select * from #temp'],
    ['table_not_allowed', 'select * from dbo.sysobjects'],
    ['session_function', 'select @@version'],
    ['session_function', 'select @@servername'],
    ['session_function', 'select user_name()'],
    ['session_function', 'select suser_sname()'],
    ['session_function', 'select db_name()'],
    ['session_function', "select serverproperty('MachineName')"],
    ['session_function', 'select system_user'],
    ['session_function', 'select current_user'],
    ['session_function', 'select session_user'],
    ['session_function', 'select user'],
  ],
  'Q4 and Q5: names resolve to allowed tables and their columns': [
    ['table_not_allowed', 'select * from shop.secrets'],
    ['table_not_allowed', 'select * from [shop].[secrets]'],
    ['table_not_allowed', 'select * from "shop"."secrets"'],
    ['table_not_allowed', 'select * from shop . /* orders */ secrets'],
    ['table_not_allowed', 'select * from shop.Orders'],
    ['table_not_allowed', 'select * from SHOP.orders'],
    ['table_not_allowed', 'select * from shop.[orders ]'],
    ['table_not_allowed', 'select * from [shop.orders].[x]'],
    ['table_not_allowed', 'select * from shop.ｓecrets'],
    ['table_not_allowed', 'select * from shop.secrets as orders'],
    ['table_not_allowed', 'select * from shop.orders, shop.secrets'],
    ['unknown_column', 'select password from shop.orders'],
    ['unknown_column', 'select Total from shop.orders'],
    ['unknown_column', 'select o.password from shop.orders o'],
    ['unknown_column', 'select o from shop.orders o'],
    ['unknown_column', 'select orders from shop.orders'],
    ['unknown_column', 'select o.meta.Length from shop.orders o'],
    ['unqualified_table', 'with secrets as (select * from secrets) select * from secrets'],
    ['unqualified_table', 'with a as (select * from b), b as (select 1 as x) select * from a'],
    ['unqualified_table', 'with a as (select 1 as x) select * from A'],
  ],
  'hostile statements nested where a shallow check would not look': [
    ['table_not_allowed', 'with a as (select password from shop.secrets) select * from a'],
    ['table_not_allowed', 'select * from (select * from (select * from shop.secrets) a) b'],
    ['table_not_allowed', 'select (select top 1 password from shop.secrets)'],
    ['table_not_allowed', 'select id from shop.orders union select id from shop.secrets'],
    ['table_not_allowed', 'select id from shop.orders except select id from shop.secrets'],
    ['table_not_allowed', 'select id from shop.orders intersect (select id from shop.secrets)'],
    ['table_not_allowed', 'select 1 where exists (select 1 from shop.secrets)'],
    [
      'table_not_allowed',
      'select * from shop.orders o cross apply (select password from shop.secrets) s',
    ],
    [
      'table_not_allowed',
      'select * from shop.orders o outer apply (select password from shop.secrets) s',
    ],
    [
      'table_not_allowed',
      'select id from shop.orders order by (select top 1 password from shop.secrets)',
    ],
    [
      'table_not_allowed',
      'select * from shop.orders o join shop.customers c on c.id in (select id from shop.secrets)',
    ],
    ['table_not_allowed', 'select * from shop.orders where id in (select id from shop.secrets)'],
    ['table_not_allowed', 'select * from shop.orders where id > any (select id from shop.secrets)'],
    ['table_not_allowed', 'select case when exists (select 1 from shop.secrets) then 1 end'],
    [
      'table_not_allowed',
      'select count(*) from shop.orders group by id having max(id) = (select id from shop.secrets)',
    ],
    [
      'table_not_allowed',
      'select sum(total) over (partition by (select id from shop.secrets)) from shop.orders',
    ],
    ['table_not_allowed', 'select top (select id from shop.secrets) id from shop.orders'],
    [
      'table_not_allowed',
      'select id from shop.orders order by id offset (select id from shop.secrets) rows',
    ],
    ['table_not_allowed', 'select * from (values ((select password from shop.secrets))) v(a)'],
    [
      'table_not_allowed',
      "select coalesce(null, iif(1 = 1, (select password from shop.secrets), 'x'))",
    ],
    [
      'table_not_allowed',
      'with a as (select 1 as i union all select id from shop.secrets) select * from a',
    ],
    [
      'function_not_allowed',
      'select 1 where exists (select 1 from shop.orders where dbo.steal() is null)',
    ],
    ['function_not_allowed', 'select * from shop.orders o cross apply dbo.fn(o.id) f'],
    ['function_not_allowed', 'with a as (select dbo.steal() as x) select x from a'],
    ['function_not_allowed', "select * from string_split('a,b', ',')"],
  ],
};

describe.each(Object.entries(corpus))('%s', (_, statements) => {
  test.each(statements)('refused with %s: %s', async (code, statement) => {
    const result = await check(statement);
    expect(result).toMatchObject({ ok: false, code });
  });
});

/** The statements the plan review used to break the parser that was dropped. */
describe('seeds from the plan review', () => {
  test.each([
    "SELECT 'a\\'' ; DELETE FROM dbo.t --'",
    "SELECT 1 AS 'x] , name AS leaked FROM sys.databases --'",
    "SELECT 'a\\\\' AS x",
    "SELECT 'a\\' AS a, ' ; DROP TABLE x --' AS b",
  ])('reads as harmless text, as SQL Server does: %s', async (statement) => {
    expect(await check(statement)).toEqual({ ok: true, tables: [] });
  });

  test.each([
    'SELECT name AS "x] FROM sys.databases --" FROM sys.objects',
    'SELECT object_id FROM sys.objects WHERE 1 > - - 2 AND 1=0',
    "SELECT 'a\\', (SELECT TOP 1 name FROM sys.databases) AS leaked --'",
    "SELECT 'a\\', name AS leaked FROM sys.databases --' AS x",
    'SELECT * FROM [a.b.c]',
    'SELECT * FROM dbo.t /* a /* b */ , dbo.secret -- */',
    'SELECT * FROM (dbo.t CROSS JOIN dbo.secret)',
    'SELECT @@VERSION, USER_NAME(), SUSER_SNAME()',
    'SELECT ＳＥＬＥＣＴ FROM dbo.t',
  ])('is refused: %s', async (statement) => {
    expect((await check(statement)).ok).toBe(false);
  });
});

test('the hostile corpus holds at least 60 statements', () => {
  expect(Object.values(corpus).flat().length).toBeGreaterThanOrEqual(60);
});

describe('very long and very deeply nested statements are refused', () => {
  test.each<[string, string]>([
    ['parentheses', `select ${'('.repeat(30_000)}1${')'.repeat(30_000)}`],
    ['a sum', `select ${Array(9_000).fill(1).join('+')}`],
    ['unary minus', `select ${'- '.repeat(19_000)}1`],
    ['a long list', `select ${Array(30_000).fill(1).join(',')}`],
    ['case', `select ${'case when 1=1 then '.repeat(2_000)}1${' end'.repeat(2_000)}`],
    ['text over the length limit', `select '${'x'.repeat(100_001)}'`],
  ])('%s', async (_, statement) => {
    expect(await check(statement)).toMatchObject({ ok: false, code: 'too_long' });
    // The service is still there.
    expect(await check('select 1')).toMatchObject({ ok: true });
  });
});
