import { fileURLToPath } from 'node:url';
import { migrate as drizzleMigrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './client.ts';

export const migrationsFolder = fileURLToPath(new URL('../migrations', import.meta.url));

/** Applies every pending migration. Safe to run from several processes at once. */
export async function migrate(url: string): Promise<void> {
  const { db, pool, close } = createDb(url, { max: 2 });
  const lock = await pool.connect();
  try {
    await lock.query("select pg_advisory_lock(hashtext('datapilot:migrate'))");
    await drizzleMigrate(db, { migrationsFolder });
  } finally {
    // Closing the connection releases the lock.
    lock.release(true);
    await close();
  }
}
