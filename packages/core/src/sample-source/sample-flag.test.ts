// The `sample` flag is for what screens say. It must decide nothing about access.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { dataSources } from '@datapilot/db';
import { eq } from 'drizzle-orm';
import {
  createDataSource,
  type DataDeps,
  getDataSource,
  listDataSources,
  testDataSource,
  updateDataSource,
} from '../data-sources/index.ts';
import { createWorld } from '../data-sources/testing.ts';
import { executeQuery } from '../query-execution/index.ts';

let world: Awaited<ReturnType<typeof createWorld>>;

beforeAll(async () => {
  world = await createWorld();
});
afterAll(() => world?.drop());

type Tenant = Awaited<ReturnType<Awaited<ReturnType<typeof createWorld>>['tenant']>>;

/** What a call answers: `ok`, or the code it refused with. */
const outcome = (work: Promise<unknown>) =>
  work.then(
    (value) => (value as { error?: { code: string } })?.error?.code ?? 'ok',
    (error) => (error as { code: string }).code,
  );

/** Every decision made about a data source, with the flag as given. */
async function decisions(flag: boolean) {
  const at: Tenant = await world.tenant();
  const deps: DataDeps = world.deps();
  const refusing = world.deps({}, { network: async () => ({ allow: [] }) });
  const viewer = await at.person('viewer');
  const good = await world.source(deps, at, ['customers']);
  const writer = await world.source(
    deps,
    at,
    ['customers'],
    await world.customer.login(['grant select, insert on shop.customers to {role}']),
  );
  await deps.db
    .update(dataSources)
    .set({ sample: flag })
    .where(eq(dataSources.workspaceId, at.workspaceId));

  const query = (of: DataDeps, actor: Tenant['admin'], id: string, sql: string) =>
    outcome(executeQuery(of, actor, at.workspaceId, id, sql));
  const select = 'SELECT name FROM shop.customers';
  const found: Record<string, unknown> = {};
  for (const [role, actor] of [
    ['admin', at.admin],
    ['analyst', at.analyst],
    ['viewer', viewer],
  ] as const) {
    found[`${role} reads details`] = await outcome(
      getDataSource(deps.db, actor, at.workspaceId, good.id),
    );
    found[`${role} lists`] = await outcome(listDataSources(deps.db, actor, at.workspaceId));
    found[`${role} queries`] = await query(deps, actor, good.id, select);
    found[`${role} tests`] = await outcome(testDataSource(deps, actor, at.workspaceId, good.id));
  }
  found['guard: a table not allowed'] = await query(
    deps,
    at.analyst,
    good.id,
    'SELECT * FROM shop.orders',
  );
  found['guard: a write'] = await query(deps, at.analyst, good.id, 'DELETE FROM shop.customers');
  found['write-capable credential'] = await query(deps, at.analyst, writer.id, select);
  found['network: query'] = await query(refusing, at.analyst, good.id, select);
  const refused = await testDataSource(refusing, at.admin, at.workspaceId, good.id);
  found['network: test'] = refused.ok ? 'ok' : refused.code;
  return found;
}

test('no permission, network or guard decision differs with the flag', async () => {
  const [plain, flagged] = [await decisions(false), await decisions(true)];
  expect(flagged).toEqual(plain);
  // The table is not vacuous: it holds both grants and refusals.
  expect(plain).toMatchObject({
    'admin queries': 'ok',
    'analyst reads details': 'FORBIDDEN',
    'viewer queries': 'FORBIDDEN',
    'guard: a table not allowed': 'table_not_allowed',
    'write-capable credential': 'write_capable',
    'network: test': 'address_refused',
  });
});

describe('who sets the flag', () => {
  const flagOf = async (id: string) =>
    (await world.database.db.select().from(dataSources).where(eq(dataSources.id, id)))[0]?.sample;

  test('not the input of a create or an update', async () => {
    const at = await world.tenant();
    const deps = world.deps();
    const settings = await world.customer.reader();
    const input = { ...world.input(settings), sample: true };
    const made = await createDataSource(deps, at.admin, at.workspaceId, input);
    expect(await flagOf(made.id)).toBe(false);
    await updateDataSource(deps, at.admin, at.workspaceId, made.id, {
      name: 'Renamed',
      sample: true,
    } as { name: string });
    expect(await flagOf(made.id)).toBe(false);
  });

  test('new connection details clear it, a new name does not', async () => {
    const at = await world.tenant();
    const deps = world.deps();
    const settings = await world.customer.reader();
    const made = await createDataSource(deps, at.admin, at.workspaceId, world.input(settings), {
      sample: true,
    });
    const change = (input: Parameters<typeof updateDataSource>[4]) =>
      updateDataSource(deps, at.admin, at.workspaceId, made.id, input);
    await change({ name: 'Renamed' });
    expect(await flagOf(made.id)).toBe(true);
    await change({ host: 'localhost', password: settings.password });
    expect(await flagOf(made.id)).toBe(false);
  });
});
