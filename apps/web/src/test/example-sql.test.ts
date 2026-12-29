// The example in the query box must be a statement the guard accepts, whatever the table is called.
import { describe, expect, test } from 'bun:test';
import { type Dialect, guard } from '@datapilot/connectors';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import { exampleSql } from '../features/data-sources/example-sql';

const parser = { url: process.env.TEST_SQL_PARSER_URL ?? 'http://127.0.0.1:58080' };

const NAMES = [
  ['shop', 'orders'],
  ['Sales', 'OrderItems'],
  ['my schema', 'order lines'],
  ['public', 'order'],
  ['user', 'select'],
  ['shop', 'ยอดขาย'],
  ['a]b', 'c"d'],
  ['dbo', '2024'],
] as const;

const cases = [
  { type: 'postgresql', dialect: 'postgres' },
  { type: 'sqlserver', dialect: 'tsql' },
] as const;

const check = (sql: string, dialect: Dialect, schema: string, name: string) =>
  guard(sql, { dialect, parser, tables: [{ schema, name, columns: ['id'] }] });

describe.each(cases)('the example for $type', ({ type, dialect }) => {
  test.each(NAMES)('passes the guard for %s.%s', async (schema, name) => {
    expect(await check(exampleSql(type, { schema, name }), dialect, schema, name)).toEqual({
      ok: true,
      tables: [{ schema, name }],
    });
  });
});

test('a name that needs no quoting is left as it is', () => {
  const table = { schema: 'shop', name: 'order_items' };
  expect(exampleSql('postgresql', table)).toBe('SELECT * FROM shop.order_items');
  expect(exampleSql('sqlserver', table)).toBe('SELECT * FROM shop.order_items');
});

test('quotes are the dialect’s own, with the closing one doubled', () => {
  expect(exampleSql('postgresql', { schema: 'Sales', name: 'a"b' })).toBe(
    'SELECT * FROM "Sales"."a""b"',
  );
  expect(exampleSql('sqlserver', { schema: 'Sales', name: 'a]b' })).toBe(
    'SELECT * FROM [Sales].[a]]b]',
  );
});

test('every word PostgreSQL reserves is quoted', async () => {
  const server = await createPostgresFixture();
  const { rows } = await server.admin.query<{ word: string }>(
    "select word from pg_get_keywords() where catcode in ('R', 'T')",
  );
  await server.drop();
  const bare = rows.filter(
    ({ word }) => !exampleSql('postgresql', { schema: 'shop', name: word }).endsWith(`"${word}"`),
  );
  expect(bare).toEqual([]);
});
