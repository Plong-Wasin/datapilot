import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import sql from 'mssql';
import { TSQL_SESSION_SETTINGS } from '../index.ts';
import { check, setupSql } from './fixtures.ts';

const server = new URL(
  process.env.TEST_MSSQL_URL ?? 'mssql://sa:Datapilot_Dev_Only1@127.0.0.1:14339',
);
const connect = (database: string) =>
  new sql.ConnectionPool({
    server: server.hostname,
    port: Number(server.port),
    user: decodeURIComponent(server.username),
    password: decodeURIComponent(server.password),
    database,
    options: { trustServerCertificate: true },
  }).connect();
const database = `datapilot_guard_${crypto.randomUUID().replaceAll('-', '')}`;

let admin: sql.ConnectionPool;
let pool: sql.ConnectionPool;

beforeAll(async () => {
  admin = await connect('master');
  await admin.request().batch(`create database ${database}`);
  pool = await connect(database);
  for (const statement of setupSql) await pool.request().batch(statement);
}, 60_000);

afterAll(async () => {
  await pool?.close();
  await admin
    ?.request()
    .batch(
      `alter database ${database} set single_user with rollback immediate; drop database ${database}`,
    );
  await admin?.close();
}, 60_000);

const analytics = [
  'select 1',
  'select 1;',
  'select * from shop.orders',
  'select o.* from shop.orders as o',
  'select shop.orders.id, shop.orders.* from shop.orders',
  'select [Day], [Total Amount] from shop.[Daily Sales]',
  'select "Total Amount" from shop."Daily Sales"',
  'select distinct top (10) percent with ties status from shop.orders order by status',
  'select count(*), count(distinct customer_id), count_big(*), sum(total), avg(total), min(total), max(total) from shop.orders',
  "select status, count(*) as n from shop.orders where status in (N'paid', N'void') group by status having count(*) > 0 order by n desc",
  'select year(created_at) as y, month(created_at) as m, sum(total) as revenue from shop.orders group by year(created_at), month(created_at) order by y, m',
  'select datetrunc(month, created_at) as month, sum(total) from shop.orders group by datetrunc(month, created_at) order by month',
  'select datepart(yy, created_at), datename(weekday, created_at), datediff(day, created_at, sysdatetimeoffset()) from shop.orders',
  'select * from shop.orders where created_at >= dateadd(day, -30, getdate())',
  "select * from shop.orders where created_at between '2026-01-01' and current_timestamp",
  "select created_at at time zone 'SE Asia Standard Time' from shop.orders",
  "select eomonth(created_at), datefromparts(2026, 1, 31), format(created_at, 'yyyy-MM', 'th-TH') from shop.orders",
  'select id, row_number() over (partition by customer_id order by created_at) from shop.orders',
  'select id, rank() over (order by total desc), dense_rank() over (order by total), lag(total) over (order by id), lead(total, 1, 0) over (order by id) from shop.orders',
  'select sum(total) over (order by created_at rows between 6 preceding and current row) from shop.orders',
  'select ntile(4) over (order by total), percent_rank() over (order by total), first_value(total) over (order by id) from shop.orders',
  'select percentile_cont(0.5) within group (order by total) over (partition by status) from shop.orders',
  "select string_agg(name, N', ') within group (order by name) from shop.customers",
  "select sum(case when status = N'paid' then total else 0 end), sum(iif(total > 50, 1, 0)) from shop.orders",
  'select round(avg(total), 2), ceiling(sum(total)), floor(min(total)), abs(-1), 7 % 3, power(2, 10), sqrt(16) from shop.orders',
  'select coalesce(total, 0), isnull(total, 0), nullif(total, 0), greatest(total, 0), least(total, 100) from shop.orders',
  'select lower(name), upper(name), len(name), left(name, 2), right(name, 2), substring(name, 1, 2), trim(name), ltrim(rtrim(name)) from shop.customers',
  "select concat_ws(N'-', name, region), name + N' ' + region, charindex(N'n', name), replace(name, N'n', N'N') from shop.customers",
  "select * from shop.customers where name like N'%สม%' or region like 'n!%%' escape '!'",
  "select * from shop.customers where name = N'สมชาย' and region = N'เหนือ'",
  "select N'ยอดขาย' as [หัวข้อ], sum(total) as [ยอดรวม] from shop.orders order by [ยอดรวม]",
  "select 'ยอดขาย' as 'label', total = sum(total) from shop.orders",
  'select cast(total as int), convert(varchar(10), created_at, 120), try_cast(status as int), try_convert(date, status), cast(meta as nvarchar(max)) from shop.orders',
  "select json_value(meta, '$.channel') from shop.orders where isjson(meta) = 1",
  'select c.name, o.total from shop.customers c inner join shop.orders o on o.customer_id = c.id',
  'select c.name, o.total from shop.customers as c left join shop.orders as o on o.customer_id = c.id and o.total > 10',
  'select * from (shop.customers c cross join shop.products p) full outer join shop.orders o on o.customer_id = c.id',
  'select c.name, t.total from shop.customers c cross apply (select top 1 total from shop.orders o where o.customer_id = c.id order by total desc) t',
  'select c.name, t.n from shop.customers c outer apply (select count(*) as n from shop.orders o where o.customer_id = c.id) as t',
  'select c.name, v.label from shop.customers c cross apply (values (c.name), (c.region)) v(label)',
  'select * from (values (1, 2), (3, 4)) as v(a, b) order by a',
  'select x.id from (select id from shop.orders) as x where x.id > 0',
  'with paid as (select * from shop.orders where total > 0) select count(*) from paid',
  'with a (k, v) as (select customer_id, sum(total) from shop.orders group by customer_id), b as (select k from a) select b.k, a.v from b join a on a.k = b.k',
  'with n as (select 1 as i union all select i + 1 from n where i < 5) select sum(i) from n',
  'select (select max(total) from shop.orders) as top_total',
  'select * from shop.customers c where exists (select 1 from shop.orders o where o.customer_id = c.id)',
  'select * from shop.customers where id not in (select customer_id from shop.orders)',
  'select * from shop.orders where total >= all (select total from shop.orders)',
  'select id from shop.customers except select customer_id from shop.orders',
  'select id from shop.customers intersect select customer_id from shop.orders',
  'select id from shop.customers union all select id from shop.products order by id desc',
  '(select id from shop.orders union select id from shop.products) except select id from shop.customers',
  'select region, count(*) from shop.customers group by rollup(region)',
  'select region, name, count(*) from shop.customers group by grouping sets ((region, name), (region), ())',
  'select region, grouping(region), count(*) from shop.customers group by cube(region)',
  'select id from shop.orders order by total desc offset 0 rows fetch next 10 rows only',
  "select * from shop.orders where total is not null and not (total < 0 or status <> N'paid')",
  'select -total, total * 1.07, total / nullif(total, 0), id & 1, id | 2 from shop.orders',
  '-- monthly\nselect /* /* nested */ */ 1',
];

describe('ordinary analytics statements', () => {
  test('there are at least 40', () => {
    expect(analytics.length).toBeGreaterThanOrEqual(40);
  });

  test.each(analytics)('are accepted and run: %s', async (statement) => {
    expect(await check(statement)).toMatchObject({ ok: true });
    const transaction = pool.transaction();
    await transaction.begin();
    try {
      await transaction.request().batch(TSQL_SESSION_SETTINGS);
      await transaction.request().query(statement);
    } finally {
      await transaction.rollback();
    }
  });

  test('report each table once, spelled as the snapshot holds it', async () => {
    expect(await check('select * from shop.orders o join shop.orders p on p.id = o.id')).toEqual({
      ok: true,
      tables: [{ schema: 'shop', name: 'orders' }],
    });
  });

  test.each([
    [
      'PIVOT',
      'select * from (select region, id from shop.customers) s pivot (count(id) for region in ([north])) p',
    ],
    ['UNPIVOT', 'select * from shop.products unpivot (v for k in (name, category)) u'],
  ])('refuse %s by name', async (name, statement) => {
    const result = await check(statement);
    expect(result).toMatchObject({ ok: false, code: 'unsupported' });
    expect(result.ok ? '' : result.message).toContain(name);
  });
});
