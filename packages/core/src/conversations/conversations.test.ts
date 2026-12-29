import { afterAll, beforeAll, expect, test } from 'bun:test';
import { agentRuns, queryExecutions, runEvents } from '@datapilot/db';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { executeRun } from '../agent-runs/execute.ts';
import { cancelRun, listRunQueries } from '../agent-runs/index.ts';
import { claimRun } from '../agent-runs/store.ts';
import { createRunWorld, silentAnnouncer } from '../agent-runs/testing.ts';
import { createWorld } from '../data-sources/testing.ts';
import { executeQuery, readResult } from '../query-execution/index.ts';
import {
  askQuestion,
  deleteConversation,
  getConversation,
  listConversations,
  renameConversation,
  startConversation,
} from './index.ts';

let world: Awaited<ReturnType<typeof createRunWorld>>;
beforeAll(async () => {
  world = await createRunWorld();
}, 60_000);
afterAll(() => world?.drop(), 60_000);

const deps = () => ({ db: world.database.db, enqueue: async () => {} });
const removal = (published: string[]) => ({
  db: world.database.db,
  announcer: {
    ...silentAnnouncer,
    publish: async (runId: string) => {
      published.push(runId);
    },
  },
});

test('an author renames their own conversation, and nobody else can', async () => {
  const at = await world.tenant();
  const other = await at.person('admin');
  const { conversation } = await startConversation(deps(), at.analyst, at.workspaceId, 'Sales?');
  const { db } = world.database;
  await renameConversation(db, at.analyst, at.workspaceId, conversation.id, 'Sales this year');
  const [found] = await listConversations(db, at.analyst, at.workspaceId);
  expect(found?.title).toBe('Sales this year');
  await expect(
    renameConversation(db, other, at.workspaceId, conversation.id, 'Mine'),
  ).rejects.toMatchObject({ status: 404 });
});

test('deleting cancels the active run and removes runs and events', async () => {
  const at = await world.tenant();
  const other = await at.person('admin');
  const { db } = world.database;
  const { conversation, run } = await startConversation(
    deps(),
    at.analyst,
    at.workspaceId,
    'Sales?',
  );
  await claimRun(db, run.id, { leaseMs: 10_000, maxAttempts: 3 });
  const published: string[] = [];
  await expect(
    deleteConversation(removal(published), other, at.workspaceId, conversation.id),
  ).rejects.toMatchObject({ status: 404 });
  await deleteConversation(removal(published), at.analyst, at.workspaceId, conversation.id);
  expect(published).toEqual([run.id]);
  expect(await db.select().from(agentRuns).where(eq(agentRuns.id, run.id))).toEqual([]);
  expect(await db.select().from(runEvents).where(eq(runEvents.runId, run.id))).toEqual([]);
});

test('a question back to the member is told apart from an answer', async () => {
  const at = await world.tenant();
  const { db } = world.database;
  const { conversation, run } = await startConversation(
    deps(),
    at.analyst,
    at.workspaceId,
    'Sales?',
  );
  const tool = {
    name: 'ask_person',
    description: 'Asks.',
    inputSchema: z.object({ question: z.string() }),
    run: async (_: unknown, context: { conclude: (answer: string) => void }) => {
      context.conclude('root = Stack([])');
      return {};
    },
  };
  const { run: model } = world.deps(
    [{ steps: [{ tool: 'ask_person', input: { question: 'Which?' } }] }],
    { tools: [tool], checkedAnswer: true },
  );
  await executeRun(model, run.id);
  const found = await getConversation(db, at.analyst, at.workspaceId, conversation.id);
  expect(found.runs[0]?.askedBack).toBe(true);
  await askQuestion(deps(), at.analyst, at.workspaceId, conversation.id, 'This year');
  const after = await getConversation(db, at.analyst, at.workspaceId, conversation.id);
  expect(after.runs[1]?.askedBack).toBe(false);
});

test('the statements of a run are the author’s to read, and their records stay after deletion', async () => {
  const world = await createWorld();
  try {
    const at = await world.tenant();
    const deps = world.deps();
    const source = await world.source(deps, at);
    const conversations = { db: deps.db, enqueue: async () => {} };
    const { conversation, run } = await startConversation(
      conversations,
      at.analyst,
      at.workspaceId,
      'Who buys?',
    );
    const report = await executeQuery(
      deps,
      at.analyst,
      at.workspaceId,
      source.id,
      'select id from shop.customers',
    );
    await deps.db
      .update(agentRuns)
      .set({ queryExecutionIds: [report.executionId] })
      .where(eq(agentRuns.id, run.id));
    const found = await listRunQueries(deps.db, at.analyst, at.workspaceId, run.id);
    expect(found).toEqual([
      expect.objectContaining({
        sql: 'select id from shop.customers',
        resultId: report.resultId,
        tables: [{ schema: 'shop', name: 'customers' }],
        dataSource: { id: source.id, name: source.name, sample: false },
      }),
    ]);
    const page = { offset: 0, limit: 10 };
    const result = await readResult(
      deps.db,
      at.analyst,
      at.workspaceId,
      report.resultId ?? '',
      page,
    );
    expect(result.sql).toBe('select id from shop.customers');
    await expect(listRunQueries(deps.db, at.admin, at.workspaceId, run.id)).rejects.toMatchObject({
      status: 404,
    });
    await cancelRun(
      { db: deps.db, announcer: silentAnnouncer },
      at.analyst,
      at.workspaceId,
      run.id,
    );
    await deleteConversation(
      { db: deps.db, announcer: silentAnnouncer },
      at.analyst,
      at.workspaceId,
      conversation.id,
    );
    const kept = await deps.db
      .select()
      .from(queryExecutions)
      .where(eq(queryExecutions.id, report.executionId));
    expect(kept).toHaveLength(1);
  } finally {
    await world.drop();
  }
}, 60_000);
