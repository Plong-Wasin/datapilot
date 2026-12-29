// "Was this right?": what a member says about their answer, and who reads it.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { conversations } from '@datapilot/db';
import { createTestDatabase, createWorkspace, type TestDatabase } from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import { listAudit } from '../audit/index.ts';
import { deprecateKnowledge } from '../knowledge/index.ts';
import { createKnowledgeWorld, refused, term, write } from '../knowledge/testing.ts';
import {
  closeAnswerFeedback,
  getAnswerFeedback,
  listAnswerFeedback,
  saveAnswerFeedback,
} from './index.ts';
import { answeredRun } from './testing.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

type World = Awaited<ReturnType<typeof createKnowledgeWorld>>;

const say = (
  world: World,
  runId: string,
  input: Parameters<typeof saveAnswerFeedback>[4],
  actor = world.people.analyst,
) => saveAnswerFeedback(world.db, actor, world.workspaceId, runId, input);
const list = (world: World, actor = world.people.admin) =>
  listAnswerFeedback(world.db, actor, world.workspaceId);

describe('feedback on an answer', () => {
  test('is stored with its reason, note and question, and may be changed', async () => {
    const world = await createKnowledgeWorld(database);
    const runId = await answeredRun(world, world.people.analyst, { question: 'Sales last week?' });
    await say(world, runId, { verdict: 'wrong', reason: 'definition', note: 'Tax is in it.' });
    expect(await list(world)).toMatchObject([
      {
        runId,
        verdict: 'wrong',
        reason: 'definition',
        note: 'Tax is in it.',
        question: 'Sales last week?',
        memberName: expect.any(String),
        updatedAt: expect.any(Date),
      },
    ]);
    await say(world, runId, { verdict: 'wrong', reason: 'missing' });
    expect(await list(world)).toMatchObject([{ reason: 'missing', note: null }]);
    expect(
      await getAnswerFeedback(world.db, world.people.analyst, world.workspaceId, runId),
    ).toEqual({ feedback: { verdict: 'wrong', reason: 'missing', note: null } });
  });

  test('“right” keeps no question, reason or note', async () => {
    const world = await createKnowledgeWorld(database);
    const runId = await answeredRun(world, world.people.analyst);
    await say(world, runId, { verdict: 'wrong', reason: 'other', note: 'Hm.' });
    await say(world, runId, { verdict: 'right' });
    expect(await list(world)).toMatchObject([
      { verdict: 'right', reason: null, note: null, question: null },
    ]);
  });

  test('is audited, and approves nothing', async () => {
    const world = await createKnowledgeWorld(database);
    const runId = await answeredRun(world, world.people.analyst);
    await say(world, runId, { verdict: 'right' });
    expect(await listAudit(world.db, world.people.admin, world.workspaceId)).toMatchObject([
      { action: 'answer_feedback.saved', targetType: 'answer_feedback' },
    ]);
  });

  test('needs a reason when wrong, and a finished answer', async () => {
    const world = await createKnowledgeWorld(database);
    const runId = await answeredRun(world, world.people.analyst);
    expect(await refused(say(world, runId, { verdict: 'wrong' } as never))).toBe('422 VALIDATION');
    const failed = await answeredRun(world, world.people.analyst, { status: 'failed' });
    expect(await refused(say(world, failed, { verdict: 'right' }))).toBe('409 RUN_NOT_ANSWERED');
  });

  test('goes with its conversation', async () => {
    const world = await createKnowledgeWorld(database);
    const runId = await answeredRun(world, world.people.analyst);
    await say(world, runId, { verdict: 'right' });
    await world.db
      .delete(conversations)
      .where(eq(conversations.organizationId, world.organization.id));
    expect(await list(world)).toEqual([]);
  });
});

describe('who says and who reads', () => {
  test('only the member who asked says it about their answer', async () => {
    const world = await createKnowledgeWorld(database);
    const { owner, admin, viewer, analyst } = world.people;
    const runId = await answeredRun(world, analyst);
    for (const actor of [owner, admin]) {
      expect(await refused(say(world, runId, { verdict: 'right' }, actor))).toBe('404 NOT_FOUND');
      expect(await refused(getAnswerFeedback(world.db, actor, world.workspaceId, runId))).toBe(
        '404 NOT_FOUND',
      );
    }
    expect(await refused(say(world, runId, { verdict: 'right' }, viewer))).toBe('403 FORBIDDEN');
  });

  test('only those who may approve knowledge read the list', async () => {
    const world = await createKnowledgeWorld(database);
    const { owner, admin, analyst, viewer, orgAdmin } = world.people;
    for (const actor of [owner, admin]) expect(await list(world, actor)).toEqual([]);
    for (const actor of [analyst, viewer, orgAdmin]) {
      expect(await refused(list(world, actor))).toBe('403 FORBIDDEN');
    }
  });

  test('another organization finds nothing', async () => {
    const world = await createKnowledgeWorld(database);
    const other = await createKnowledgeWorld(database);
    const runId = await answeredRun(world, world.people.analyst);
    const theirs = other.people.admin;
    for (const call of [
      () => listAnswerFeedback(world.db, theirs, world.workspaceId),
      () => getAnswerFeedback(world.db, theirs, world.workspaceId, runId),
      () => saveAnswerFeedback(world.db, theirs, world.workspaceId, runId, { verdict: 'right' }),
      () => saveAnswerFeedback(other.db, theirs, other.workspaceId, runId, { verdict: 'right' }),
    ]) {
      expect(await refused(call())).toBe('404 NOT_FOUND');
    }
  });
});

describe('“Done” with a piece of feedback', () => {
  const wrong = async (world: World) => {
    const runId = await answeredRun(world, world.people.analyst);
    await say(world, runId, { verdict: 'wrong', reason: 'definition' });
    const [entry] = await list(world);
    return { runId, id: entry?.id ?? '' };
  };
  const done = (world: World, id: string, actor = world.people.admin) =>
    closeAnswerFeedback(world.db, actor, world.workspaceId, id);

  test('closes it for every approver, with who and when, and is audited', async () => {
    const world = await createKnowledgeWorld(database);
    const { id } = await wrong(world);
    await done(world, id);
    const [first] = await list(world, world.people.owner);
    expect(first?.closedAt).toBeInstanceOf(Date);
    expect(first?.closedByName).toBeString();
    await done(world, id, world.people.owner);
    const [again] = await list(world);
    expect(again?.closedAt).toEqual(first?.closedAt as Date);
    expect(again?.closedByName).toBe(first?.closedByName as string);
    const audit = await listAudit(world.db, world.people.admin, world.workspaceId);
    expect(audit.filter((each) => each.action === 'answer_feedback.closed')).toHaveLength(1);
  });

  test('is open again once the member says something else', async () => {
    const world = await createKnowledgeWorld(database);
    const { id, runId } = await wrong(world);
    await done(world, id);
    await say(world, runId, { verdict: 'wrong', reason: 'missing' });
    expect(await list(world)).toMatchObject([{ closedAt: null, closedByName: null }]);
  });

  test('is for those who may approve: owner and workspace admin', async () => {
    const world = await createKnowledgeWorld(database);
    const { id } = await wrong(world);
    const { analyst, viewer, orgAdmin, owner } = world.people;
    for (const actor of [analyst, viewer, orgAdmin]) {
      expect(await refused(done(world, id, actor))).toBe('403 FORBIDDEN');
    }
    await done(world, id, owner);
  });

  test('finds nothing from another workspace or organization', async () => {
    const world = await createKnowledgeWorld(database);
    const other = await createKnowledgeWorld(database);
    const { id } = await wrong(world);
    const second = await createWorkspace(world.db, world.organization.id);
    expect(
      await refused(closeAnswerFeedback(world.db, world.people.owner, second.id, id)),
    ).toBe('404 NOT_FOUND');
    for (const call of [
      () => done(world, id, other.people.admin),
      () => closeAnswerFeedback(other.db, other.people.admin, other.workspaceId, id),
    ]) {
      expect(await refused(call())).toBe('404 NOT_FOUND');
    }
    expect(await list(world)).toMatchObject([{ closedAt: null }]);
  });
});

describe('the definitions the answer used', () => {
  test('are named beside the feedback, to be corrected', async () => {
    const world = await createKnowledgeWorld(database);
    const mine = await write(world, term('Net sales'));
    const wide = await write(world, term('Customer'), world.people.owner, 'organization');
    const gone = await write(world, term('Basket'));
    const runId = await answeredRun(world, world.people.analyst, {
      used: [mine.versionId, wide.versionId, gone.versionId],
    });
    await deprecateKnowledge(world.db, world.people.admin, world.workspaceId, gone.id);
    await say(world, runId, { verdict: 'wrong', reason: 'definition' });
    const [entry] = await list(world);
    expect(entry?.definitions).toEqual([
      { itemId: mine.id, title: 'Net sales', workspaceId: world.workspaceId },
      { itemId: wide.id, title: 'Customer', workspaceId: null },
    ]);
  });
});
