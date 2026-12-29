// What a reader finds under an answer, to correct the definitions behind it.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createTestDatabase, type TestDatabase } from '@datapilot/db/testing';
import { answeredRun } from '../answer-feedback/testing.ts';
import { getAnswerKnowledge } from './correct.ts';
import { deprecateKnowledge, saveKnowledgeVersion } from './index.ts';
import { proposeKnowledge } from './propose.ts';
import { createKnowledgeWorld, readOf, refused, term, write } from './testing.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

const read = (
  world: Awaited<ReturnType<typeof createKnowledgeWorld>>,
  runId: string,
  actor = world.people.analyst,
) => getAnswerKnowledge(world.db, actor, world.workspaceId, runId);

describe('the definitions an answer used', () => {
  test('each with who approved it and when, and what the answer said', async () => {
    const world = await createKnowledgeWorld(database);
    const made = await write(world, term('Net sales'));
    const wide = await write(world, term('Customer'), world.people.owner, 'organization');
    const runId = await answeredRun(world, world.people.analyst, {
      used: [made.versionId, wide.versionId],
      answer:
        'root = Stack([a, b])\na = Text("Net sales were high.")\nb = InsightCard("Refunds", "Few this month.", ["r1"])',
    });
    const found = await read(world, runId);
    expect(found.used).toMatchObject([
      { itemId: made.id, versionId: made.versionId, title: 'Net sales', changed: false },
      { itemId: wide.id, title: 'Customer', workspaceId: null, changed: false },
    ]);
    expect(found.used[0]?.approvedAt).toBeInstanceOf(Date);
    expect(found.used[0]?.approvedByName).toEqual(expect.any(String));
    expect(found.statement).toBe('Net sales were high.\nRefunds\nFew this month.');
    expect(found.unseen).toBe(0);
    expect(found.proposals).toEqual([]);
  });

  test('a definition that changed since the answer says so, and one no longer true', async () => {
    const world = await createKnowledgeWorld(database);
    const edited = await write(world, term('Net sales'));
    const gone = await write(world, term('Basket'));
    const runId = await answeredRun(world, world.people.analyst, {
      used: [edited.versionId, gone.versionId],
    });
    await saveKnowledgeVersion(world.deps, world.people.admin, world.workspaceId, edited.id, {
      title: 'Net sales',
      body: 'Sales less refunds.',
      save: 'approve',
      read: await readOf(world.db, edited.id),
    });
    await deprecateKnowledge(world.db, world.people.admin, world.workspaceId, gone.id);
    expect((await read(world, runId)).used).toMatchObject([
      { versionId: edited.versionId, changed: true, deprecated: false },
      { versionId: gone.versionId, changed: true, deprecated: true },
    ]);
  });

  test('one that is hidden from the reader now is counted, not named', async () => {
    const world = await createKnowledgeWorld(database);
    const source = await world.source();
    const made = await write(
      world,
      term('Order', { dataSourceId: source.id, references: [{ schema: 'shop', table: 'orders' }] }),
    );
    const runId = await answeredRun(world, world.people.analyst, { used: [made.versionId] });
    await source.allow('customers');
    expect(await read(world, runId)).toMatchObject({ used: [], unseen: 1 });
  });

  test('the proposals the run made, with what became of them', async () => {
    const world = await createKnowledgeWorld(database);
    const runId = await answeredRun(world, world.people.analyst);
    const proposed = await proposeKnowledge(
      world.deps,
      world.people.analyst,
      world.workspaceId,
      { type: 'term', title: 'Repeat customer', body: 'Two orders.', confidence: 'medium' },
      { agentRunId: runId },
    );
    expect((await read(world, runId)).proposals).toMatchObject([
      {
        itemId: proposed.id,
        versionId: proposed.versionId,
        title: 'Repeat customer',
        status: 'pending',
      },
    ]);
  });
});

describe('who reads it', () => {
  test('only the member who asked, while they may query', async () => {
    const world = await createKnowledgeWorld(database);
    const { owner, admin, analyst, viewer, orgAdmin } = world.people;
    const runId = await answeredRun(world, analyst);
    for (const actor of [owner, admin]) {
      expect(await refused(read(world, runId, actor))).toBe('404 NOT_FOUND');
    }
    expect(await refused(read(world, runId, viewer))).toBe('403 FORBIDDEN');
    expect(await refused(read(world, runId, orgAdmin))).toBe('403 FORBIDDEN');
    for (const actor of [owner, admin]) {
      const own = await answeredRun(world, actor);
      expect((await read(world, own, actor)).used).toEqual([]);
    }
  });

  test('another organization finds nothing', async () => {
    const world = await createKnowledgeWorld(database);
    const other = await createKnowledgeWorld(database);
    const runId = await answeredRun(world, world.people.analyst);
    expect(
      await refused(getAnswerKnowledge(world.db, other.people.admin, world.workspaceId, runId)),
    ).toBe('404 NOT_FOUND');
    expect(await refused(read(other, runId, other.people.admin))).toBe('404 NOT_FOUND');
  });
});
