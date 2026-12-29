// "Was this right?": what a member says about their answer, and who reads it.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { conversations } from '@datapilot/db';
import { createTestDatabase, type TestDatabase } from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import { listAudit } from '../audit/index.ts';
import { createKnowledgeWorld, refused } from '../knowledge/testing.ts';
import { getAnswerFeedback, listAnswerFeedback, saveAnswerFeedback } from './index.ts';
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
      listAnswerFeedback(world.db, theirs, world.workspaceId),
      getAnswerFeedback(world.db, theirs, world.workspaceId, runId),
      saveAnswerFeedback(world.db, theirs, world.workspaceId, runId, { verdict: 'right' }),
      saveAnswerFeedback(other.db, theirs, other.workspaceId, runId, { verdict: 'right' }),
    ]) {
      expect(await refused(call)).toBe('404 NOT_FOUND');
    }
  });
});
