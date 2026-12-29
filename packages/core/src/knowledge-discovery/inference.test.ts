// Inferred relationships against real schemas: what the two databases report, not hand-made types.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createSqlServerFixture } from '@datapilot/connectors/testing/sqlserver';
import { createDataSource, setAllowedTables } from '../data-sources/index.ts';
import { createWorld } from '../data-sources/testing.ts';
import { listKnowledge } from '../knowledge/index.ts';
import { discover, inferredRelationshipTitles } from './testing.ts';

let world: Awaited<ReturnType<typeof createWorld>>;
beforeAll(async () => {
  world = await createWorld();
}, 60_000);
afterAll(() => world?.drop(), 60_000);

// `orders.customer_id` is a declared key, `invoices.customer_id` and `refunds.order_id` are not.
const UNDECLARED = [
  'create table shop.invoices (invoice_no int primary key, customer_id int not null)',
  'create table shop.refunds (id int primary key, order_id bigint, note varchar(50))',
];
const EXPECTED = [
  'shop.invoices.customer_id → shop.customers.id',
  'shop.refunds.order_id → shop.orders.id',
];
const ALLOWED = ['customers', 'orders', 'invoices', 'refunds'].map((name) => ({
  schema: 'shop',
  name,
}));

async function twice(
  deps: ReturnType<typeof world.deps>,
  sourceType: 'postgresql' | 'sqlserver',
  settings: Parameters<typeof world.input>[0],
) {
  const at = await world.tenant();
  const source = await createDataSource(
    deps,
    at.admin,
    at.workspaceId,
    world.input(settings, {
      type: sourceType,
      tls: sourceType === 'sqlserver' ? 'unverified' : 'off',
    }),
  );
  expect(await world.sync(deps, at, source.id)).toBe('succeeded');
  await setAllowedTables(deps.db, at.admin, at.workspaceId, source.id, ALLOWED);

  const first = await discover(deps, at.admin, at.workspaceId, source.id);
  expect(first).toMatchObject({ status: 'succeeded', progress: { proposed: 2, known: 0 } });
  const second = await discover(deps, at.admin, at.workspaceId, source.id);
  expect(second).toMatchObject({ status: 'succeeded', progress: { proposed: 0, known: 2 } });

  const items = await listKnowledge(deps.db, at.admin, at.workspaceId, {});
  expect(inferredRelationshipTitles(items)).toEqual(EXPECTED);
}

test('PostgreSQL: inferred relationships, none for declared keys, none twice', async () => {
  for (const statement of UNDECLARED) await world.customer.admin.query(statement);
  await twice(world.deps(), 'postgresql', await world.customer.reader());
}, 60_000);

test('SQL Server: inferred relationships, none for declared keys, none twice', async () => {
  const server = await createSqlServerFixture();
  try {
    for (const statement of UNDECLARED) await server.run(statement);
    await twice(world.deps(), 'sqlserver', await server.reader());
  } finally {
    await server.drop();
  }
}, 90_000);
