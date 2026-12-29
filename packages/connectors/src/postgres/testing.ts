import pg from 'pg';
import type { ConnectorSettings } from '../types.ts';

const ADMIN_URL =
  process.env.TEST_DATABASE_URL ??
  'postgres://datapilot:datapilot-dev-only@127.0.0.1:5442/postgres';

const unique = () => `dpc_${process.pid}_${Math.random().toString(36).slice(2, 10)}`;

/** A throwaway PostgreSQL database with its own roles. `drop` removes both. */
export async function createPostgresFixture() {
  const url = new URL(ADMIN_URL);
  const name = unique();
  const server = new pg.Client({ connectionString: ADMIN_URL });
  await server.connect();
  await server.query(`create database ${name}`);
  const owner = new URL(ADMIN_URL);
  owner.pathname = `/${name}`;
  const admin = new pg.Client({ connectionString: owner.href });
  await admin.connect();
  const roles: string[] = [];

  const settings: ConnectorSettings = {
    host: url.hostname,
    port: Number(url.port || 5432),
    database: name,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    tls: 'off',
  };

  /** A login that can connect and use `shop`, plus whatever `grants` adds to `{role}`. */
  async function login(grants: string[] = [], attributes = ''): Promise<ConnectorSettings> {
    const user = unique();
    roles.push(user);
    await admin.query(`create role ${user} login password 'Reader_pass1' ${attributes}`);
    await admin.query(`grant usage on schema shop to ${user}`);
    for (const grant of grants) await admin.query(grant.replaceAll('{role}', user));
    return { ...settings, user, password: 'Reader_pass1' };
  }

  await admin.query(`
    create schema shop;
    create table shop.customers (id int primary key, name text not null);
    comment on table shop.customers is 'People who buy';
    comment on column shop.customers.name is 'Full name';
    create table shop.orders (
      id bigint primary key,
      customer_id int not null references shop.customers (id),
      total numeric(30, 4),
      placed date,
      at timestamp(6),
      paid boolean
    );
    create view shop.big_orders as select id from shop.orders where total > 100;
    insert into shop.customers values (1, 'Ann'), (2, 'Bo');
    insert into shop.orders values
      (9007199254740993, 1, 12345678901234567890.1234, '2024-03-01', '2024-03-01 10:20:30.123456', true);
    analyze;
  `);

  return {
    name,
    admin,
    settings,
    login,
    reader: () => login(['grant select on all tables in schema shop to {role}']),
    /** Statements of other sessions still running in this database. */
    async running(): Promise<number> {
      const { rows } = await server.query<{ count: number }>(
        `select count(*)::int as count from pg_stat_activity
         where datname = $1 and state = 'active' and pid <> $2`,
        [name, (admin as unknown as { processID: number }).processID],
      );
      return rows[0]?.count ?? 0;
    },
    async drop() {
      await admin.end();
      await server.query(`drop database if exists ${name} with (force)`);
      for (const role of roles) await server.query(`drop role ${role}`);
      await server.end();
    },
  };
}
