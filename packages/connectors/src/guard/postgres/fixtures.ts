import type { Table } from '../types.ts';

const table = (schema: string, name: string, ...columns: string[]): Table => ({
  schema,
  name,
  columns,
});

/** What a workspace admin opened in the test database. */
export const allowed: Table[] = [
  table('shop', 'orders', 'id', 'customer_id', 'status', 'total', 'created_at', 'meta', 'tags'),
  table('shop', 'customers', 'id', 'name', 'region', 'created_at'),
  table('shop', 'order_items', 'order_id', 'product_id', 'qty', 'price'),
  table('shop', 'products', 'id', 'name', 'category', 'price'),
  table('shop', 'Daily Sales', 'Day', 'Total Amount'),
];

/** The same database, including the tables nobody allowed and two user-defined functions. */
export const setupSql = `
  create schema shop;
  create table shop.orders (id int, customer_id int, status text, total numeric(12,2),
    created_at timestamptz, meta jsonb, tags text[]);
  create table shop.customers (id int, name text, region text, created_at date);
  create table shop.order_items (order_id int, product_id int, qty int, price numeric(12,2));
  create table shop.products (id int, name text, category text, price numeric(12,2));
  create table shop."Daily Sales" ("Day" date, "Total Amount" numeric);
  create table shop.secrets (id int, password text);
  create table shop."Orders" (id int, password text);
  create table public.orders (id int, password text);
  insert into shop.orders values (1, 1, 'paid', 100, now(), '{"channel":"web","items":[1,2]}', '{a,b}');
  insert into shop.customers values (1, 'Ann', 'north', '2026-01-01');
  insert into shop.order_items values (1, 1, 2, 50);
  insert into shop.products values (1, 'Pen', 'office', 50);
  insert into shop."Daily Sales" values ('2026-01-01', 100);
  create function public.leak(shop.orders) returns text language sql as $$ select 'leaked'::text $$;
  create function public.steal() returns text language sql as $$ select 'stolen'::text $$;
`;
