import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { Client } from 'pg';
import { guard } from '../index.ts';
import { allowed, setupSql } from './fixtures.ts';

const adminUrl =
  process.env.TEST_DATABASE_URL ??
  'postgres://datapilot:datapilot-dev-only@127.0.0.1:5442/postgres';
const database = `datapilot_guard_${crypto.randomUUID().replaceAll('-', '')}`;

let admin: Client;
let client: Client;

beforeAll(async () => {
  admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${database}`);
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  client = new Client({ connectionString: url.href });
  await client.connect();
  await client.query(setupSql);
});

afterAll(async () => {
  await client?.end();
  await admin?.query(`drop database if exists ${database} with (force)`);
  await admin?.end();
});

const analytics = [
  'select 1',
  'select 1;',
  'select * from shop.orders',
  'select o.* from shop.orders o',
  'select shop.orders.id, shop.orders.* from shop.orders',
  'table shop.products',
  'values (1, 2), (3, 4)',
  'select count(*), count(distinct customer_id), sum(total), avg(total), min(total), max(total) from shop.orders',
  "select status, count(*) as n from shop.orders where status in ('paid', 'void') group by status having count(*) > 0 order by n desc",
  "select date_trunc('month', created_at) as month, sum(total) as revenue from shop.orders group by month order by month",
  "select to_char(created_at, 'YYYY-MM') as ym, sum(total) from shop.orders group by 1 order by 1",
  'select extract(year from created_at) as y, extract(dow from created_at) from shop.orders',
  "select * from shop.orders where created_at >= now() - interval '30 days'",
  'select * from shop.orders where created_at between current_date - 7 and current_timestamp',
  "select date '2026-01-31' + 1, timestamp '2026-01-01 00:00', created_at at time zone 'Asia/Bangkok' from shop.orders",
  'select id, row_number() over (partition by customer_id order by created_at) from shop.orders',
  'select id, rank() over w, dense_rank() over w, lag(total) over w, lead(total) over w from shop.orders window w as (order by total desc)',
  'select sum(total) over (order by created_at rows between 6 preceding and current row) from shop.orders',
  'select ntile(4) over (order by total), percent_rank() over (order by total) from shop.orders',
  'select percentile_cont(0.5) within group (order by total), mode() within group (order by status) from shop.orders',
  "select count(*) filter (where status = 'paid'), sum(total) filter (where total > 10) from shop.orders",
  "select string_agg(name, ', ' order by name), array_agg(distinct region) from shop.customers",
  'select round(avg(total), 2), ceil(sum(total)), floor(min(total)), abs(-1), mod(7, 3), power(2, 10), sqrt(16) from shop.orders',
  'select width_bucket(total, 0, 1000, 10), greatest(total, 0), least(total, 100), nullif(total, 0), coalesce(total, 0) from shop.orders',
  "select lower(name), upper(name), initcap(name), length(name), left(name, 2), substring(name from 1 for 2), trim(both ' ' from name) from shop.customers",
  "select concat_ws('-', name, region), name || ' ' || region, split_part(name, ' ', 1), position('n' in name) from shop.customers",
  "select * from shop.customers where name ilike '%an%' and name like 'A%' and region similar to 'n%' and name ~* '^a'",
  "select regexp_replace(name, '\\s+', ' ', 'g'), format('%s (%s)', name, region) from shop.customers",
  "select total::int, id::text, cast(total as numeric(10, 2)), '1 day'::interval, '{}'::jsonb, tags::varchar[] from shop.orders",
  "select meta ->> 'channel', meta -> 'items', meta #>> '{items,0}', meta @> '{\"channel\":\"web\"}', meta ? 'channel' from shop.orders",
  "select jsonb_array_length(meta -> 'items'), jsonb_typeof(meta), jsonb_extract_path_text(meta, 'channel') from shop.orders",
  "select e.value from shop.orders o, jsonb_array_elements(o.meta -> 'items') e",
  'select e.key, e.value from shop.orders o cross join lateral jsonb_each_text(o.meta) as e',
  'select k from shop.orders o, jsonb_object_keys(o.meta) as k',
  'select t.tag, t.n from shop.orders o, unnest(o.tags) with ordinality as t(tag, n)',
  'select tags[1], array_length(tags, 1), cardinality(tags), id = any(array[1, 2]) from shop.orders',
  "select d::date as day, coalesce(sum(o.total), 0) from generate_series(current_date - 30, current_date, interval '1 day') d left join shop.orders o on o.created_at::date = d::date group by 1 order by 1",
  'select g, n.n from generate_series(1, 3) as g, generate_series(1, 2) n',
  'select c.name, sum(oi.qty * oi.price) as revenue from shop.order_items oi join shop.orders o on o.id = oi.order_id join shop.customers c on c.id = o.customer_id group by c.name order by revenue desc limit 10 offset 0',
  'select * from shop.order_items join shop.products on products.id = order_items.product_id',
  'select id, qty from shop.order_items join (select id as product_id, id from shop.products) p using (product_id)',
  'select j.id, j.name from (shop.orders o join shop.customers c using (id)) j',
  'select name from shop.customers natural join shop.products',
  'select c.name, o.total from shop.customers c left join lateral (select total from shop.orders where customer_id = c.id order by total desc limit 1) o on true',
  'with m as (select customer_id, sum(total) as spent from shop.orders group by customer_id) select c.name, m.spent from m join shop.customers c on c.id = m.customer_id',
  'with a(k, v) as (select id, total from shop.orders), b as materialized (select k from a) select * from b',
  'with recursive r(n) as (select 1 union all select n + 1 from r where n < 5) select n from r',
  'with recursive r as (select 1 as n union all select r.n + 1 from r where r.n < 5) select sum(n) from r',
  'select d.spent, d.status from (select status, sum(total) as spent from shop.orders group by status) as d where d.spent > 0',
  'select v.a, v.b from (values (1, 2)) as v(a, b)',
  'select column1, column2 from (values (1, 2)) as v',
  'select u.a, u.b from unnest(array[1], array[2]) as u(a, b)',
  'select id from shop.orders where total > (select avg(total) from shop.orders)',
  'select name from shop.customers c where exists (select 1 from shop.orders o where o.customer_id = c.id)',
  'select name from shop.customers where id not in (select customer_id from shop.orders)',
  'select id, (select count(*) from shop.order_items i where i.order_id = o.id) from shop.orders o',
  'select region from shop.customers union select category from shop.products order by region',
  'select id from shop.orders intersect all select order_id from shop.order_items',
  'select distinct on (customer_id) customer_id, total from shop.orders order by customer_id, total desc',
  'select region, name, count(*), grouping(region) from shop.customers group by rollup (region, name)',
  'select region as r, count(*) from shop.customers group by grouping sets ((r), ())',
  "select case when total > 50 then 'big' else 'small' end as size, count(*) from shop.orders group by size",
  'select to_jsonb(o), row_to_json(o), count(o) from shop.orders o group by o.*',
  "select jsonb_build_object('name', name, 'region', region), json_agg(name) from shop.customers group by name, region",
  'select "Day", "Total Amount" from shop."Daily Sales" order by "Total Amount" desc nulls last',
  'select d."Day" from shop."Daily Sales" as d where d."Total Amount" is not null',
  'select ID, Total from SHOP.ORDERS where STATUS is distinct from null',
  "select name from shop.customers where to_tsvector('simple', name) @@ plainto_tsquery('simple', 'ann') order by name collate \"C\"",
  'select (total > 0) is true, id between symmetric 5 and 1, (id, total) in ((1, 100)) from shop.orders',
  "select make_interval(days => 3), age(created_at), date_part('month', created_at) from shop.orders",
  'select pg_catalog.lower(name), pg_catalog.count(*) over () from shop.customers',
  'select exists (select 1 from shop.orders), array(select id from shop.orders order by id)',
  'select total / nullif(sum(total) over (), 0) * 100 as share_pct from shop.orders',
];

describe('ordinary analytics is accepted and runs with search_path = pg_catalog', () => {
  test.each(analytics)('%s', async (sql) => {
    const result = await guard(sql, { dialect: 'postgres', tables: allowed });
    expect(result).toMatchObject({ ok: true });
    await client.query('begin read only');
    try {
      await client.query('set local search_path = pg_catalog');
      await client.query(sql);
    } finally {
      await client.query('rollback');
    }
  });

  test('the corpus holds at least 40 distinct statements', () => {
    expect(new Set(analytics).size).toBeGreaterThanOrEqual(40);
  });

  test('an accepted statement reports each allowed table it reads once', async () => {
    const result = await guard(
      'with o as (select * from shop.orders) select * from o, shop.customers c where exists (select 1 from shop.orders)',
      { dialect: 'postgres', tables: allowed },
    );
    expect(result).toEqual({
      ok: true,
      tables: [
        { schema: 'shop', name: 'orders' },
        { schema: 'shop', name: 'customers' },
      ],
    });
  });
});

describe('attribute-style calls reach a real function on PostgreSQL, so the guard refuses them', () => {
  test.each(['select o.leak as v from shop.orders o', 'select (o).leak as v from shop.orders o'])(
    '%s',
    async (sql) => {
      // Without the guard, PostgreSQL runs public.leak(orders).
      await client.query('set search_path = public');
      const { rows } = await client.query(sql);
      await client.query('reset search_path');
      expect(rows).toEqual([{ v: 'leaked' }]);

      const result = await guard(sql, { dialect: 'postgres', tables: allowed });
      expect(result.ok).toBe(false);
    },
  );

  test('pg_catalog functions stay reachable that way under search_path = pg_catalog', async () => {
    await client.query('set search_path = pg_catalog');
    const { rows } = await client.query('select o.to_json is not null as v from shop.orders o');
    await client.query('reset search_path');
    expect(rows).toEqual([{ v: true }]);

    const result = await guard('select o.to_json from shop.orders o', {
      dialect: 'postgres',
      tables: allowed,
    });
    expect(result).toMatchObject({ ok: false, code: 'unknown_column' });
  });
});
