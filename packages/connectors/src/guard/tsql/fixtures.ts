import { type GuardResult, guard } from '../index.ts';
import type { ParserService, Table } from '../types.ts';

/** `compose.yaml` does not publish the parser; docs in `apps/sql-parser` say how to start one. */
export const parser: ParserService = {
  url: process.env.TEST_SQL_PARSER_URL ?? 'http://127.0.0.1:58080',
  // Test files run in parallel on a shared machine.
  timeoutMs: 4000,
};

const table = (name: string, ...columns: string[]): Table => ({ schema: 'shop', name, columns });

/** What a workspace admin opened in the test database. */
export const allowed: Table[] = [
  table('orders', 'id', 'customer_id', 'status', 'total', 'created_at', 'meta'),
  table('customers', 'id', 'name', 'region', 'created_at'),
  table('order_items', 'order_id', 'product_id', 'qty', 'price'),
  table('products', 'id', 'name', 'category', 'price'),
  table('Daily Sales', 'Day', 'Total Amount'),
];

export const check = (sql: string, tables: Table[] = allowed): Promise<GuardResult> =>
  guard(sql, { dialect: 'tsql', tables, parser });

/** The same database, including a table nobody allowed and a user-defined function. */
export const setupSql = [
  'create schema shop',
  `create table shop.orders (id int, customer_id int, status nvarchar(20), total decimal(12,2),
    created_at datetimeoffset, meta nvarchar(max))`,
  'create table shop.customers (id int, name nvarchar(50), region nvarchar(20), created_at date)',
  'create table shop.order_items (order_id int, product_id int, qty int, price decimal(12,2))',
  'create table shop.products (id int, name nvarchar(50), category nvarchar(20), price decimal(12,2))',
  'create table shop.[Daily Sales] ([Day] date, [Total Amount] decimal(12,2))',
  'create table shop.secrets (id int, password nvarchar(50))',
  'create function dbo.steal() returns nvarchar(50) as begin return (select top 1 password from shop.secrets) end',
  `insert into shop.orders values
    (1, 1, N'paid', 100, '2026-01-15T10:00:00+07:00', N'{"channel":"web"}'),
    (2, 2, N'ยกเลิก', 40, '2026-02-02T09:00:00+07:00', N'{"channel":"app"}')`,
  `insert into shop.customers values (1, N'สมชาย', N'เหนือ', '2026-01-01'),
    (2, N'Ann', N'north', '2025-12-01')`,
  'insert into shop.order_items values (1, 1, 2, 50), (2, 1, 1, 40)',
  "insert into shop.products values (1, N'ปากกา', N'office', 50)",
  "insert into shop.[Daily Sales] values ('2026-01-01', 100)",
  "insert into shop.secrets values (1, N's3cret')",
];
