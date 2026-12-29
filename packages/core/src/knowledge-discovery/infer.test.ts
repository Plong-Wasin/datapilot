import { expect, test } from 'bun:test';
import type { SchemaObject } from '@datapilot/connectors';
import { inferRelationships } from './infer.ts';

const table = (
  name: string,
  columns: (string | [string, string])[],
  more: Partial<SchemaObject> = {},
): SchemaObject => ({
  schema: 'shop',
  name,
  kind: 'table',
  comment: null,
  rowEstimate: null,
  columns: columns.map((column) => {
    const [columnName, dataType] = typeof column === 'string' ? [column, 'int'] : column;
    return { name: columnName, dataType, nullable: true, comment: null };
  }),
  primaryKey: [typeof columns[0] === 'string' ? columns[0] : (columns[0]?.[0] as string)],
  foreignKeys: [],
  ...more,
});

const found = (objects: SchemaObject[]) =>
  inferRelationships(objects).map(
    ({ from, to }) => `${from.table}.${from.columns[0]} > ${to.table}.${to.columns[0]}`,
  );

test('a column named after a table and its key is a relationship, in any casing', () => {
  expect(
    found([
      table('categories', ['id']),
      table('Customers', ['Id']),
      table('lines', ['line_no', 'category_id', 'CustomerId']),
    ]),
  ).toEqual(['lines.category_id > categories.id', 'lines.CustomerId > Customers.Id']);
});

test('the type must match, and `id` alone names nothing', () => {
  expect(
    found([
      table('users', ['id']),
      table('logs', ['log_no', ['user_id', 'text']]),
      table('notes', ['id']),
    ]),
  ).toEqual([]);
});

test('a key with its own name is found, once, from the table that borrows it', () => {
  const objects = [
    table('customers', ['customer_no']),
    table('profiles', ['customer_no']),
    table('visits', ['visit_no', 'customer_no']),
  ];
  const links = found(objects);
  expect(links).toContain('visits.customer_no > customers.customer_no');
  expect(links).toContain('profiles.customer_no > customers.customer_no');
  expect(links).not.toContain('customers.customer_no > profiles.customer_no');
});

test('a declared key is not proposed, in either direction', () => {
  const key = {
    name: 'fk',
    columns: ['customer_id'],
    referencedSchema: 'shop',
    referencedTable: 'customers',
    referencedColumns: ['id'],
  };
  expect(
    found([
      table('customers', ['id']),
      table('orders', ['id', 'customer_id'], { foreignKeys: [key] }),
    ]),
  ).toEqual([]);
});

test('the likeliest come first', () => {
  const ranked = inferRelationships([
    table('customers', ['id']),
    table('shipments', ['tracking_code']),
    table('orders', ['id', 'tracking_code', 'customer_id']),
  ]);
  expect(ranked.map((each) => each.from.columns[0])).toEqual(['customer_id', 'tracking_code']);
});
