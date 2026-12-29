import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { auditEntries, dataSources, queryExecutions } from '@datapilot/db';
import { eq } from 'drizzle-orm';
import { executeQuery } from '../query-execution/index.ts';
import { createKeyring, decryptSecret, encryptSecret } from '../secrets/index.ts';
import {
  createDataSource,
  deleteDataSource,
  listAllowedTables,
  listDataSources,
  networkPolicy,
  secretContext,
  setAllowedTables,
  testConnectionSettings,
  testDataSource,
  updateDataSource,
} from './index.ts';
import { createWorld } from './testing.ts';

let world: Awaited<ReturnType<typeof createWorld>>;
beforeAll(async () => {
  world = await createWorld();
}, 60_000);
afterAll(() => world?.drop(), 60_000);

const row = async (id: string) => {
  const [found] = await world.database.db.select().from(dataSources).where(eq(dataSources.id, id));
  if (!found) throw new Error('no data source');
  return found;
};

describe('encrypted credentials (D1)', () => {
  const key = (byte: number) => Buffer.alloc(32, byte).toString('base64');

  test('a ciphertext moved to another data source fails to decrypt', async () => {
    const at = await world.tenant();
    const deps = world.deps();
    const settings = await world.customer.reader();
    const [first, second] = [
      await createDataSource(deps, at.admin, at.workspaceId, world.input(settings)),
      await createDataSource(deps, at.admin, at.workspaceId, world.input(settings)),
    ];
    const { passwordCiphertext } = await row(first.id);
    expect(decryptSecret(deps.keyring, passwordCiphertext, secretContext(first.id))).toBe(
      settings.password,
    );
    expect(() =>
      decryptSecret(deps.keyring, passwordCiphertext, secretContext(second.id)),
    ).toThrow();

    await world.database.db
      .update(dataSources)
      .set({ passwordCiphertext })
      .where(eq(dataSources.id, second.id));
    expect(await testDataSource(deps, at.admin, at.workspaceId, second.id)).toMatchObject({
      ok: false,
      code: 'credential_unreadable',
    });
  });

  test('an old key id still decrypts after rotation', () => {
    const before = createKeyring({ ENCRYPTION_KEY: key(1), ENCRYPTION_KEY_ID: 'a' });
    const old = encryptSecret(before, 'secret', 'here');
    const after = createKeyring({
      ENCRYPTION_KEY: key(2),
      ENCRYPTION_KEY_ID: 'b',
      ENCRYPTION_OLD_KEYS: { a: key(1) },
    });
    expect(decryptSecret(after, old, 'here')).toBe('secret');
    expect(encryptSecret(after, 'secret', 'here')).toStartWith('v1:b:');
    const without = createKeyring({ ENCRYPTION_KEY: key(2), ENCRYPTION_KEY_ID: 'b' });
    expect(() => decryptSecret(without, old, 'here')).toThrow();
  });
});

test('changing host, port, database or user without the password is refused (D2)', async () => {
  const at = await world.tenant();
  const deps = world.deps();
  const created = await world.source(deps, at);
  const before = await row(created.id);
  const changes = [
    { host: 'attacker.example' },
    { port: 6543 },
    { database: 'other' },
    { user: 'other' },
  ];
  for (const change of changes) {
    await expect(
      updateDataSource(deps, at.admin, at.workspaceId, created.id, change),
    ).rejects.toMatchObject({ code: 'PASSWORD_REQUIRED' });
  }
  expect(await row(created.id)).toEqual(before);

  await updateDataSource(deps, at.admin, at.workspaceId, created.id, { name: 'Renamed' });
  const moved = await updateDataSource(deps, at.admin, at.workspaceId, created.id, {
    database: 'other',
    password: 'another',
  });
  expect(moved).toMatchObject({ database: 'other', status: 'untested' });
  // What was allowed in the old database is not allowed in the new one.
  expect(await listAllowedTables(deps.db, at.admin, at.workspaceId, created.id)).toEqual([]);
});

test('a write-capable credential is named by the test and cannot run a query (D3)', async () => {
  const at = await world.tenant();
  const deps = world.deps();
  const writer = await world.customer.login([
    'grant select on all tables in schema shop to {role}',
    'grant insert on shop.customers to {role}',
  ]);
  const created = await world.source(deps, at, ['customers'], writer);
  const report = await testDataSource(deps, at.admin, at.workspaceId, created.id);
  expect(report).toMatchObject({ ok: true, canWrite: true });
  expect(JSON.stringify(report)).toContain('INSERT');
  expect((await row(created.id)).status).toBe('write_capable');

  const run = await executeQuery(
    deps,
    at.analyst,
    at.workspaceId,
    created.id,
    'select name from shop.customers',
  );
  expect(run).toMatchObject({
    outcome: 'refused',
    resultId: null,
    error: { code: 'write_capable' },
  });
});

test('a table added later is not allowed and cannot be queried (D4)', async () => {
  const at = await world.tenant();
  const deps = world.deps();
  const reader = await world.customer.reader();
  const created = await world.source(deps, at, ['customers'], reader);
  await world.customer.admin.query(`
    create table shop.added_later (id int);
    grant select on shop.added_later to ${reader.user}`);
  expect(await world.sync(deps, at, created.id)).toBe('succeeded');

  const visible = await listAllowedTables(deps.db, at.analyst, at.workspaceId, created.id);
  expect(visible.map((table) => table.name)).toEqual(['customers']);
  const run = await executeQuery(
    deps,
    at.analyst,
    at.workspaceId,
    created.id,
    'select id from shop.added_later',
  );
  expect(run).toMatchObject({ outcome: 'refused', error: { code: 'table_not_allowed' } });

  // A table that is dropped and made again has to be chosen again.
  await setAllowedTables(deps.db, at.admin, at.workspaceId, created.id, [
    { schema: 'shop', name: 'added_later' },
  ]);
  await world.customer.admin.query('drop table shop.added_later');
  await world.sync(deps, at, created.id);
  await world.customer.admin.query(`
    create table shop.added_later (id int);
    grant select on shop.added_later to ${reader.user}`);
  await world.sync(deps, at, created.id);
  expect(await listAllowedTables(deps.db, at.analyst, at.workspaceId, created.id)).toEqual([]);
});

test('turning TLS verification off is audited (D7)', async () => {
  const at = await world.tenant();
  const deps = world.deps();
  const settings = await world.customer.reader();
  const verified = await createDataSource(
    deps,
    at.admin,
    at.workspaceId,
    world.input(settings, { tls: 'verify' }),
  );
  const audited = async () =>
    (await deps.db.select().from(auditEntries).where(eq(auditEntries.targetId, verified.id)))
      .map((entry) => entry.action)
      .filter((action) => action === 'data_source.tls_verification_disabled');
  expect(await audited()).toHaveLength(0);
  await updateDataSource(deps, at.admin, at.workspaceId, verified.id, { tls: 'unverified' });
  expect(await audited()).toHaveLength(1);

  const unverified = await createDataSource(
    deps,
    at.admin,
    at.workspaceId,
    world.input(settings, { tls: 'off' }),
  );
  const entries = await deps.db
    .select()
    .from(auditEntries)
    .where(eq(auditEntries.targetId, unverified.id));
  expect(entries.map((entry) => entry.action)).toContain('data_source.tls_verification_disabled');
});

test('analysts see name, kind and status only, and manage nothing', async () => {
  const at = await world.tenant();
  const deps = world.deps();
  const created = await world.source(deps, at);
  expect(await listDataSources(deps.db, at.analyst, at.workspaceId)).toEqual([
    { id: created.id, name: created.name, type: 'postgresql', status: 'untested', sample: false },
  ]);
  const viewer = await at.person('viewer');
  await expect(listDataSources(deps.db, viewer, at.workspaceId)).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    deleteDataSource(deps.db, at.analyst, at.workspaceId, created.id),
  ).rejects.toMatchObject({ status: 403 });
});

test('a deleted data source loses its password and keeps its execution records', async () => {
  const at = await world.tenant();
  const deps = world.deps();
  const created = await world.source(deps, at);
  await executeQuery(deps, at.analyst, at.workspaceId, created.id, 'select id from shop.orders');
  await deleteDataSource(deps.db, at.admin, at.workspaceId, created.id);

  expect(await listDataSources(deps.db, at.admin, at.workspaceId)).toEqual([]);
  expect((await row(created.id)).passwordCiphertext).toBe('');
  expect(
    await deps.db
      .select()
      .from(queryExecutions)
      .where(eq(queryExecutions.dataSourceId, created.id)),
  ).toHaveLength(1);
});

test('DataPilot’s own services are refused unless the operator lists them (D6)', async () => {
  const at = await world.tenant();
  const settings = await world.customer.reader();
  const { password, host, port, database, user } = settings;
  const input = {
    type: 'postgresql' as const,
    host,
    port,
    database,
    user,
    password,
    tls: 'off' as const,
  };
  const refused = world.deps({}, { network: networkPolicy([], [world.database.url]) });
  expect(await testConnectionSettings(refused, at.admin, at.workspaceId, input)).toMatchObject({
    ok: false,
    code: 'address_refused',
  });
  expect((await networkPolicy([], ['http://8.8.8.8:80'])()).deny).toEqual(['8.8.8.8']);
  const listed = world.deps({}, { network: networkPolicy(['127.0.0.1/32'], [world.database.url]) });
  expect(await testConnectionSettings(listed, at.admin, at.workspaceId, input)).toMatchObject({
    ok: true,
  });
});
