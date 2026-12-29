import { describe, expect, test } from 'bun:test';
import { guard } from '../index.ts';
import type { Table } from '../types.ts';
import { allowed } from './fixtures.ts';

const check = (sql: string, tables: Table[] = allowed) =>
  guard(sql, { dialect: 'postgres', tables });

describe('a CTE named like a table that is not allowed hides it only inside its own scope', () => {
  test.each([
    'with secrets as (select 1 as id) select id from secrets',
    'select (with secrets as (select 1 as id) select id from secrets)',
    'with secrets as (select 1 as id) select * from shop.orders where id in (select id from secrets)',
  ])('accepts %s', async (sql) => {
    expect(await check(sql)).toMatchObject({ ok: true });
  });

  test.each([
    'select (with secrets as (select 1 as id) select id from secrets), x.* from secrets x',
    'select * from (with secrets as (select 1 as id) select * from secrets) a, secrets',
    'with secrets as (select 1 as id) select * from shop.secrets',
    '(with secrets as (select 1 as id) select id from secrets) union select id from secrets',
    'with a as (with secrets as (select 1 as id) select * from secrets) select * from secrets',
  ])('refuses %s', async (sql) => {
    const result = await check(sql);
    expect(result.ok).toBe(false);
  });
});

describe('names cannot reach a table that is not allowed', () => {
  test.each([
    'select * from orders',
    'select * from "orders"',
    'select * from secrets',
    'select * from public.orders',
    'select * from shop."Orders"',
    'select * from "Shop".orders',
    'select * from shop."ORDERS"',
    'select * from "shop.orders"',
    'select * from U&"shop".U&"secr\\0065ts"',
    'select * from shop.secrets as orders',
    'select * from only shop.secrets',
    'select * from shop.daily',
    'select * from shop."daily sales"',
  ])('refuses %s', async (sql) => {
    const result = await check(sql);
    expect(result.ok).toBe(false);
  });

  test('unquoted names fold to lower case, as PostgreSQL does', async () => {
    expect(await check('select ID from SHOP.Orders')).toMatchObject({
      ok: true,
      tables: [{ schema: 'shop', name: 'orders' }],
    });
  });

  test('a system schema stays refused even when the table list names it', async () => {
    const tables = [{ schema: 'pg_catalog', name: 'pg_authid', columns: ['rolname'] }];
    expect(await check('select rolname from pg_catalog.pg_authid', tables)).toMatchObject({
      code: 'system_catalog',
    });
  });
});
