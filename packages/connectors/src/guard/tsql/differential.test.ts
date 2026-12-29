import { afterAll, beforeAll, expect, test } from 'bun:test';
import sql from 'mssql';
import { createSqlServerFixture } from '../../sqlserver/testing.ts';
import { check, setupSql } from './fixtures.ts';

let fixture: Awaited<ReturnType<typeof createSqlServerFixture>>;
let pool: sql.ConnectionPool;

beforeAll(async () => {
  fixture = await createSqlServerFixture();
  const { host, port, user, password, database } = fixture.settings;
  await fixture.run('drop view shop.big_orders; drop table shop.orders; drop table shop.customers');
  for (const statement of setupSql.slice(1)) await fixture.run(statement);
  pool = await new sql.ConnectionPool({
    server: host,
    port,
    user,
    password,
    database,
    options: { encrypt: true, trustServerCertificate: true },
  }).connect();
}, 60_000);
afterAll(async () => {
  await pool?.close();
  await fixture?.drop();
}, 60_000);

/** Every kind of character that could end a word, a comment or a line for one lexer only. */
const CHARACTERS = [
  ...Array.from({ length: 0x180 }, (_, code) => code),
  ...[0x0e01, 0x0e31, 0x0e3f, 0x0e50, 0x1680, 0x180e, 0x3000, 0xfeff, 0xff04, 0xff0d, 0xff1b],
  ...Array.from({ length: 0x70 }, (_, at) => 0x2000 + at),
  ...Array.from({ length: 0x21 }, (_, at) => 0x20a0 + at),
].map((code) => String.fromCharCode(code));

/** Text that reads `shop.secrets` only when the server and the parser disagree on `c`. */
const SHAPES: ((c: string) => string)[] = [
  (c) => `select id from shop.orders where${c}--1=0 union all select 99 from shop.secrets`,
  (c) => `select id from shop.orders as x${c}--1=0 union all select 99 from shop.secrets`,
  (c) => `select id from shop.orders --${c} union all select 99 from shop.secrets`,
  (c) => `select id from shop.orders /*${c}/ union all select 99 from shop.secrets --*/`,
  (c) => `select '${c}' as a, id from shop.orders --' union all select 'x', 99 from shop.secrets`,
  (c) => `select 1 as [${c}] --] union all select 99 from shop.secrets`,
  (c) => `select 1 select${c}`,
];

test('no character makes the server run text the guard did not see', async () => {
  let accepted = 0;
  const leaks: string[] = [];
  await Promise.all(
    SHAPES.map(async (shape) => {
      for (const c of CHARACTERS) {
        const statement = shape(c);
        const verdict = await check(statement);
        if (!verdict.ok) continue;
        accepted++;
        const answer = await pool
          .request()
          .query(statement)
          .catch(() => undefined);
        const sets = answer ? [...(answer.recordsets as unknown as object[][])] : [];
        const secret = sets.flat().some((row) => Object.values(row).includes(99));
        if (secret || sets.length > 1) leaks.push(JSON.stringify(statement));
      }
    }),
  );
  expect(leaks).toEqual([]);
  expect(accepted).toBeGreaterThan(500);
}, 120_000);
