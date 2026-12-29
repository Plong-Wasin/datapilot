import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

export function createDb(url: string, options: { max?: number } = {}) {
  const pool = new Pool({
    connectionString: url,
    max: options.max ?? 10,
    connectionTimeoutMillis: 5_000,
  });
  // An idle client that loses its connection must not crash the process; the next query reports it.
  pool.on('error', () => {});
  return {
    db: drizzle(pool),
    pool,
    ping: async () => {
      await pool.query('select 1');
    },
    close: () => pool.end(),
  };
}

export type Database = ReturnType<typeof createDb>;
