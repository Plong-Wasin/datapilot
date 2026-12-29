import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { KnowledgeContentInput, KnowledgeType } from '@datapilot/contracts';
import { createTestDatabase, type TestDatabase } from '@datapilot/db/testing';
import {
  approveKnowledgeVersion,
  deprecateKnowledge,
  getKnowledge,
  proposeKnowledge,
  proposeKnowledgeUpdate,
  rejectKnowledgeVersion,
  saveKnowledgeVersion,
} from './index.ts';
import {
  createKnowledgeWorld,
  type KnowledgeWorld,
  readOf,
  refused,
  term,
  write,
} from './testing.ts';

let database: TestDatabase;
let world: KnowledgeWorld;
beforeAll(async () => {
  database = await createTestDatabase();
  world = await createKnowledgeWorld(database);
}, 60_000);
afterAll(() => database?.drop(), 60_000);

const from = () => ({ agentRunId: crypto.randomUUID() });
const propose = (
  title: string,
  more: Partial<KnowledgeContentInput> & { type?: KnowledgeType; dataSourceId?: string } = {},
  actor = world.people.analyst,
) =>
  proposeKnowledge(
    world.deps,
    actor,
    world.workspaceId,
    { type: 'term', title, body: 'As read.', confidence: 'medium', reason: 'Asked for.', ...more },
    from(),
  );
const reject = (made: { id: string; versionId: string }) =>
  rejectKnowledgeVersion(
    world.db,
    world.people.admin,
    world.workspaceId,
    made.id,
    made.versionId,
    {},
  );

test('a proposal waits for a person, whoever the run acts for (K2)', async () => {
  const made = await propose('Net sales', {}, world.people.owner);
  const item = await getKnowledge(world.db, world.people.admin, world.workspaceId, made.id);
  expect(item.approvedVersionId).toBeNull();
  expect(item.versions).toMatchObject([
    { status: 'pending', origin: 'ai', confidence: 'medium', reviewerUserId: null },
  ]);
  expect(item.versions[0]?.agentRunId).toBeTruthy();
});

test('it takes the right to write knowledge', async () => {
  expect(await refused(propose('By a viewer', {}, world.people.viewer))).toBe('403 FORBIDDEN');
});

test('a subject that is known, pending, rejected or deprecated is not proposed again', async () => {
  const known = '409 KNOWLEDGE_KNOWN';
  await write(world, term('Gross sales'));
  expect(await refused(propose(' GROSS  sales', { body: 'Other words.' }))).toBe(known);

  const waiting = await propose('Refund');
  expect(await refused(propose('refund'))).toBe(known);
  await reject(waiting);
  expect(await refused(propose('Refund', { body: 'Other words.' }))).toBe(known);

  const old = await write(world, term('Branch'));
  await deprecateKnowledge(world.db, world.people.admin, world.workspaceId, old.id);
  expect(await refused(propose('Branch'))).toBe(known);
  // Another type is another subject, and a person may still write a rejected one.
  await propose('Refund', { type: 'rule' });
  await write(world, term('Refund'));
});

test('a table or relationship is the same subject under any title', async () => {
  const source = await world.source();
  const side = (table: string, column: string) => ({ schema: 'shop', table, columns: [column] });
  const link = (title: string, turned = false) => {
    const ends = [side('orders', 'customer_id'), side('customers', 'id')];
    const [first, second] = turned ? ends.reverse() : ends;
    return propose(title, {
      type: 'relationship',
      dataSourceId: source.id,
      details: { from: first, to: second },
    });
  };
  await reject(await link('Orders belong to customers'));
  expect(await refused(link('Customers have orders'))).toBe('409 KNOWLEDGE_KNOWN');
  expect(await refused(link('Who ordered', true))).toBe('409 KNOWLEDGE_KNOWN');

  const about = (title: string, column?: string) =>
    propose(title, {
      type: 'table',
      dataSourceId: source.id,
      references: [{ schema: 'shop', table: 'orders', column }],
    });
  await about('Orders');
  expect(await refused(about('Purchases'))).toBe('409 KNOWLEDGE_KNOWN');
  await about('Order total', 'total');
});

test('a table that is not allowed is refused, also for a run of an admin', async () => {
  const source = await world.source();
  const call = propose(
    'Secrets',
    {
      type: 'table',
      dataSourceId: source.id,
      references: [{ schema: 'shop', table: 'secrets' }],
    },
    world.people.admin,
  );
  expect(await refused(call)).toBe('422 KNOWLEDGE_REFERENCE');
});

test('an update names the version it was made from, and waits beside it', async () => {
  const { id, versionId } = await write(world, term('Active customer'));
  const update = (basedOn: string, body = 'Better.') =>
    proposeKnowledgeUpdate(
      world.deps,
      world.people.analyst,
      world.workspaceId,
      id,
      basedOn,
      { title: 'Active customer', body, confidence: 'low' },
      from(),
    );
  expect(await refused(update(crypto.randomUUID()))).toBe('409 KNOWLEDGE_MOVED');
  const made = await update(versionId);
  expect(await refused(update(versionId))).toBe('409 KNOWLEDGE_KNOWN');
  const item = await getKnowledge(world.db, world.people.analyst, world.workspaceId, id);
  expect(item.approvedVersionId).toBe(versionId);

  await reject(made);
  expect(await refused(update(versionId, 'Other words.'))).toBe('409 KNOWLEDGE_KNOWN');
  // Once a person changed the item, there may be something new to say.
  const next = await saveKnowledgeVersion(world.deps, world.people.admin, world.workspaceId, id, {
    title: 'Active customer',
    body: 'By a person.',
    save: 'approve',
    read: await readOf(world.db, id),
  });
  const again = await update(next.versionId);
  await approveKnowledgeVersion(
    world.deps,
    world.people.admin,
    world.workspaceId,
    id,
    again.versionId,
    { approvedVersionId: next.versionId },
  );
});

test('an organization item cannot be changed by a run of a workspace', async () => {
  const { id, versionId } = await write(world, term('Group'), world.people.owner, 'organization');
  const call = proposeKnowledgeUpdate(
    world.deps,
    world.people.owner,
    world.workspaceId,
    id,
    versionId,
    { title: 'Group', body: 'Changed.', confidence: 'low' },
    from(),
  );
  expect(await refused(call)).toBe('404 NOT_FOUND');
});

test('a title taken by an item the writer cannot see is refused without naming it', async () => {
  const source = await world.source();
  const table = (title: string) =>
    term(title, {
      dataSourceId: source.id,
      references: [{ schema: 'shop', table: 'orders' }],
    });
  const { id } = await write(world, table('Hidden one'));
  const conflict = (actor: typeof world.people.admin) =>
    write(
      world,
      { ...term('Hidden one', { dataSourceId: source.id }), save: 'draft' },
      actor,
    ).catch((error) => ({ code: error.code, details: error.details }));
  await source.allow('customers');
  expect(await conflict(world.people.analyst)).toEqual({
    code: 'KNOWLEDGE_CONFLICT',
    details: undefined,
  } as never);
  expect(await conflict(world.people.admin)).toMatchObject({ details: { itemId: id } });
});

test('a proposal left waiting after a newer approval is superseded by the next one', async () => {
  const made = await write(world, term('Stale update'));
  const update = (basedOn: string, body: string) =>
    proposeKnowledgeUpdate(
      world.deps,
      world.people.analyst,
      world.workspaceId,
      made.id,
      basedOn,
      { title: 'Stale update', body, confidence: 'low' },
      from(),
    );
  await update(made.versionId, 'ai 1');
  const newer = await saveKnowledgeVersion(
    world.deps,
    world.people.admin,
    world.workspaceId,
    made.id,
    {
      title: 'Stale update',
      body: 'person',
      save: 'approve',
      read: await readOf(world.db, made.id),
    },
  );
  await update(newer.versionId, 'ai 2');
  const item = await getKnowledge(world.db, world.people.admin, world.workspaceId, made.id);
  expect(item.versions.map((each) => `${each.body}: ${each.status}`)).toEqual([
    'ai 2: pending',
    'person: approved',
    'ai 1: superseded',
    'What it means.: superseded',
  ]);
});

test('an update that leaves references out keeps those of the base version', async () => {
  const source = await world.source();
  const references = [
    { dataSourceId: source.id, schema: 'shop', table: 'orders', column: 'total' },
  ];
  const made = await write(world, term('Kept references', { references }));
  const next = await proposeKnowledgeUpdate(
    world.deps,
    world.people.analyst,
    world.workspaceId,
    made.id,
    made.versionId,
    { title: 'Kept references', body: 'new', confidence: 'low' },
    from(),
  );
  const item = await getKnowledge(world.db, world.people.admin, world.workspaceId, made.id);
  expect(item.versions.find((each) => each.id === next.versionId)?.references).toEqual(references);
});
