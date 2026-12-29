import { expect, test } from 'bun:test';
import { migrate } from '../src/migrate.ts';
import { createTestDatabase } from '../src/testing/index.ts';

test('a test database is migrated, can be migrated again, and is dropped', async () => {
  const database = await createTestDatabase();
  await migrate(database.url);
  const applied = await database.pool.query("select to_regclass('drizzle.__drizzle_migrations') t");
  expect(applied.rows[0]?.t).not.toBeNull();
  await database.drop();
  const other = await createTestDatabase();
  const { rowCount } = await other.pool.query('select 1 from pg_database where datname = $1', [
    database.name,
  ]);
  expect(rowCount).toBe(0);
  await other.drop();
});
