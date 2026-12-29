import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import { createDb, type Database } from '../client.ts';
import { migrate, migrationsFolder } from '../migrate.ts';

// Defaults match compose.yaml. Tests use servers that already run and never start containers.
export const testDatabaseUrl = () =>
  process.env.TEST_DATABASE_URL ??
  'postgres://datapilot:datapilot-dev-only@127.0.0.1:5442/postgres';
export const testRedisUrl = () => process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6389';

export type TestDatabase = Database & { name: string; url: string; drop: () => Promise<void> };

function withDatabase(name: string): string {
  const url = new URL(testDatabaseUrl());
  url.pathname = `/${name}`;
  return url.toString();
}

/** Changes whenever a migration changes, so a stale template is never cloned. */
function templateName(): string {
  const hash = createHash('sha256');
  const files = readdirSync(migrationsFolder, { recursive: true, encoding: 'utf8' }).sort();
  for (const file of files) {
    const path = join(migrationsFolder, file);
    if (statSync(path).isFile()) hash.update(file).update(readFileSync(path));
  }
  return `datapilot_template_${hash.digest('hex').slice(0, 16)}`;
}

async function withAdmin<T>(run: (admin: Client) => Promise<T>): Promise<T> {
  const admin = new Client({ connectionString: testDatabaseUrl() });
  await admin.connect();
  try {
    return await run(admin);
  } finally {
    await admin.end();
  }
}

async function ensureTemplate(admin: Client): Promise<string> {
  const name = templateName();
  // Held until the admin connection closes, so parallel processes build the template once.
  await admin.query('select pg_advisory_lock(hashtext($1))', [name]);
  const found = await admin.query('select 1 from pg_database where datname = $1', [name]);
  if (found.rowCount === 0) {
    // Migrate under another name first: a failed migration must not leave a usable template.
    const building = `${name}_building`;
    await admin.query(`drop database if exists ${building} with (force)`);
    await admin.query(`create database ${building}`);
    await migrate(withDatabase(building));
    await admin.query(`alter database ${building} rename to ${name}`);
  }
  return name;
}

/** A new migrated database on the shared server. Call `drop` when done. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const name = `datapilot_test_${randomUUID().replaceAll('-', '')}`;
  await withAdmin(async (admin) => {
    const template = await ensureTemplate(admin);
    await admin.query(`create database ${name} template ${template}`);
  });
  const url = withDatabase(name);
  const database = createDb(url, { max: 5 });
  return {
    ...database,
    name,
    url,
    drop: async () => {
      await database.close();
      await withAdmin((admin) => admin.query(`drop database if exists ${name} with (force)`));
    },
  };
}
