import sql from 'mssql';
import type { ConnectorSettings } from '../types.ts';

export const ADMIN_URL =
  process.env.TEST_MSSQL_URL ?? 'mssql://sa:Datapilot_Dev_Only1@127.0.0.1:14339';

const unique = () => `dpc_${process.pid}_${Math.random().toString(36).slice(2, 10)}`;

/** Test files run side by side, and SQL Server picks a victim when their DDL deadlocks. */
async function retried<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if ((error as { number?: number }).number !== 1205 || attempt === 5) throw error;
      await Bun.sleep(100 * attempt);
    }
  }
}

/** A throwaway SQL Server database with its own logins. `drop` removes both. */
export async function createSqlServerFixture() {
  const url = new URL(ADMIN_URL);
  const name = unique();
  const settings: ConnectorSettings = {
    host: url.hostname,
    port: Number(url.port || 1433),
    database: name,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    tls: 'unverified',
  };
  const open = async (database: string) => {
    const pool = new sql.ConnectionPool({
      server: settings.host,
      port: settings.port,
      user: settings.user,
      password: settings.password,
      database,
      options: { encrypt: true, trustServerCertificate: true },
      pool: { max: 2 },
    });
    return pool.connect();
  };
  const server = await open('master');
  const onServer = (text: string) => retried(() => server.request().batch(text));
  await onServer(`create database ${name}`);
  const admin = await open(name);
  const run = (text: string) => retried(() => admin.request().batch(text));
  const logins: string[] = [];

  /**
   * A login with a user in this database, plus whatever `grants` adds to `{user}`.
   * A grant that starts with `server: ` runs in `master`, where server permissions are given.
   */
  async function login(grants: string[] = []): Promise<ConnectorSettings> {
    const user = unique();
    logins.push(user);
    await run(`create login ${user} with password = 'Reader_pass1'`);
    await run(`create user ${user} for login ${user}`);
    for (const grant of grants) {
      const statement = grant.replaceAll('{user}', user);
      if (statement.startsWith('server: ')) await onServer(statement.slice(8));
      else await run(statement);
    }
    return { ...settings, user, password: 'Reader_pass1' };
  }

  await run('create schema shop');
  await run(`
    set xact_abort on;
    begin transaction;
    create table shop.customers (id int primary key, name nvarchar(100) not null);
    create table shop.orders (
      id bigint primary key,
      customer_id int not null references shop.customers (id),
      total decimal(30, 4),
      placed date,
      at datetime2(6),
      paid bit
    );
    insert into shop.customers values (1, 'Ann'), (2, 'Bo');
    insert into shop.orders values
      (9007199254740993, 1, 12345678901234567890.1234, '2024-03-01', '2024-03-01 10:20:30.123456', 1);
    exec sp_addextendedproperty 'MS_Description', 'People who buy',
      'schema', 'shop', 'table', 'customers';
    exec sp_addextendedproperty 'MS_Description', 'Full name',
      'schema', 'shop', 'table', 'customers', 'column', 'name';
    commit;`);
  await run('create view shop.big_orders as select id from shop.orders where total > 100');

  return {
    name,
    settings,
    run,
    onServer,
    login,
    reader: () => login(['grant select on schema::shop to {user}']),
    async running(): Promise<number> {
      const { recordset } = await server.request().query<{ count: number }>(
        `select count(*) as count from sys.dm_exec_requests
         where database_id = db_id('${name}') and session_id <> @@spid and session_id > 50`,
      );
      return recordset[0]?.count ?? 0;
    },
    async drop() {
      await admin.close();
      await onServer(`alter database ${name} set single_user with rollback immediate`);
      await onServer(`drop database ${name}`);
      for (const user of logins) await onServer(`drop login ${user}`);
      await server.close();
    },
  };
}
