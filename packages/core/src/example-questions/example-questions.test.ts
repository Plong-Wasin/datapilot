import { afterAll, beforeAll, expect, test } from 'bun:test';
import { modelChoices } from '@datapilot/db';
import { setAllowedTables } from '../data-sources/index.ts';
import { createWorld } from '../data-sources/testing.ts';
import type { ModelDeps } from '../model-settings/index.ts';
import { conversationSetup } from './index.ts';

let world: Awaited<ReturnType<typeof createWorld>>;
beforeAll(async () => {
  world = await createWorld();
}, 60_000);
afterAll(() => world?.drop(), 60_000);

function models(): ModelDeps {
  const data = world.deps();
  return {
    db: data.db,
    keyring: data.keyring,
    network: data.network,
    platform: { anthropic: { apiKey: 'never-used' } },
  };
}

test('questions come from the allowed tables only, without any model', async () => {
  const at = await world.tenant();
  await world.source(world.deps(), at, ['customers', 'orders']);
  const setup = await conversationSetup(models(), at.analyst, at.workspaceId);
  const tables = setup.exampleQuestions.map((each) => each.table);
  expect(setup.exampleQuestions.length).toBeGreaterThan(1);
  expect(setup.exampleQuestions.length).toBeLessThanOrEqual(4);
  expect(tables).toContain('orders');
  // The customers table is called by its comment.
  expect(tables.every((table) => ['People who buy', 'orders'].includes(table))).toBe(true);
  expect(setup.exampleQuestions).toContainEqual(
    expect.objectContaining({ kind: 'monthly', table: 'orders' }),
  );
  expect(setup.exampleQuestions).toContainEqual(
    expect.objectContaining({ kind: 'total', table: 'orders', column: 'total' }),
  );
});

test('a table that is not allowed is never suggested, nor named by a key', async () => {
  const at = await world.tenant();
  await world.source(world.deps(), at, ['orders']);
  const setup = await conversationSetup(models(), at.analyst, at.workspaceId);
  expect(JSON.stringify(setup)).not.toContain('customers');
});

test('says whether there is a data source, a table and a model', async () => {
  const at = await world.tenant();
  const empty = await conversationSetup(models(), at.analyst, at.workspaceId);
  expect(empty).toEqual({ hasModel: false, dataSources: [], exampleQuestions: [] });

  const source = await world.source(world.deps(), at, []);
  await world.database.db.insert(modelChoices).values({
    organizationId: at.organization.id,
    position: 0,
    platformProvider: 'anthropic',
    model: 'claude-sonnet-5-6',
  });
  const set = await conversationSetup(models(), at.analyst, at.workspaceId);
  expect(set.hasModel).toBe(true);
  expect(set.dataSources).toEqual([
    { id: source.id, name: source.name, sample: false, allowedTables: 0 },
  ]);
});

test('a viewer gets nothing', async () => {
  const at = await world.tenant();
  const viewer = await at.person('viewer');
  await expect(conversationSetup(models(), viewer, at.workspaceId)).rejects.toMatchObject({
    status: 403,
  });
});

test('a short comment names a table or a column, and otherwise its name does', async () => {
  const at = await world.tenant();
  const source = await world.source(world.deps(), at, []);
  await world.customer.admin.query(`
    create table shop.money_back (id int primary key, net_amount numeric, paid_amount numeric,
      customer_id int references shop.customers (id));
    grant select on shop.money_back to public;
    comment on table shop.money_back is 'Refunds';
    comment on column shop.money_back.net_amount is 'A very long description of what this column holds';
  `);
  await world.sync(world.deps(), at, source.id);
  await setAllowedTables(world.database.db, at.admin, at.workspaceId, source.id, [
    { schema: 'shop', name: 'customers' },
    { schema: 'shop', name: 'money_back' },
  ]);
  const { exampleQuestions } = await conversationSetup(models(), at.analyst, at.workspaceId);
  expect(exampleQuestions).toContainEqual(
    expect.objectContaining({ kind: 'total', table: 'Refunds', column: 'net amount' }),
  );
  // The customers table carries the comment "People who buy".
  expect(exampleQuestions).toContainEqual(
    expect.objectContaining({ kind: 'top', table: 'Refunds', by: 'People who buy' }),
  );
});
