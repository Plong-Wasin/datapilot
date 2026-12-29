import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createSqlServerFixture } from '@datapilot/connectors/testing/sqlserver';
import {
  agentRuns,
  organizationMembers,
  queryExecutions,
  runEvents,
  workspaceMembers,
} from '@datapilot/db';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { askQuestion, getConversation, startConversation } from '../conversations/index.ts';
import { createDataSource, setAllowedTables } from '../data-sources/index.ts';
import { createWorld } from '../data-sources/testing.ts';
import { AppError } from '../errors.ts';
import { executeQuery } from '../query-execution/index.ts';
import { executeRun } from './execute.ts';
import { cancelRun, getRun } from './index.ts';
import { recoverRuns } from './recover.ts';
import { appendEvent, claimRun } from './store.ts';
import { createRunWorld, currentTimeTool, silentAnnouncer, until } from './testing.ts';
import type { RunTool } from './tools.ts';

let world: Awaited<ReturnType<typeof createRunWorld>>;
let data: Awaited<ReturnType<typeof createWorld>>;
beforeAll(async () => {
  world = await createRunWorld();
  data = await createWorld();
}, 60_000);
afterAll(async () => {
  await world?.drop();
  await data?.drop();
}, 60_000);

const conversations = () => ({ db: world.database.db, enqueue: async () => {} });

async function ask(question = 'How many orders?') {
  const at = await world.tenant();
  const started = await startConversation(conversations(), at.analyst, at.workspaceId, question);
  return { at, conversation: started.conversation, runId: started.run.id };
}

const call = (tool: string, input: unknown = {}) => ({ tool, input });

const counting = () => {
  let runs = 0;
  const tool: RunTool = {
    ...currentTimeTool,
    run: async () => ({ count: ++runs }),
  };
  return { tool, runs: () => runs };
};

test('a question becomes a stored run with its events, answer and record (R4)', async () => {
  const { at, runId } = await ask();
  const tool: RunTool = {
    name: 'used',
    description: 'Says what it used.',
    inputSchema: z.object({}),
    run: async (_, context) => {
      await context.addQueryExecution('execution-1');
      await context.addKnowledgeVersion('version-1');
      return { rows: 2 };
    },
  };
  const { run } = world.deps(
    [
      {
        steps: [{ text: 'Looking.' }, call('used')],
        usage: { promptTokens: 10, completionTokens: 2 },
      },
      { steps: [{ text: 'Two.' }], usage: { promptTokens: 20, completionTokens: 3 } },
    ],
    { tools: [tool] },
  );
  await executeRun(run, runId);

  expect(await getRun(run.db, at.analyst, at.workspaceId, runId)).toMatchObject({
    status: 'completed',
    answer: 'Looking.\n\nTwo.',
    error: null,
    provider: 'anthropic',
    model: 'fake-model',
    inputTokens: 30,
    outputTokens: 5,
    queryExecutionIds: ['execution-1'],
    knowledgeVersionIds: ['version-1'],
  });
  const events = await world.events(runId);
  expect(events.map((event) => event.seq)).toEqual(events.map((_, i) => i + 1));
  expect(events.map((event) => event.type)).toEqual([
    'attempt.started',
    'text.delta',
    'tool.started',
    'tool.finished',
    'text.delta',
    'run.completed',
  ]);
  // Rows never travel with events.
  expect(JSON.stringify(events)).not.toContain('rows');
});

test('the database refuses a run or event naming another organization (T1)', async () => {
  const { runId } = await ask();
  const other = await world.tenant();
  const { db } = world.database;
  const run = await world.stored(runId);
  const refused = (write: Promise<unknown>) =>
    write.then(
      () => 'written',
      (failure: { cause?: { constraint?: string } }) => failure.cause?.constraint,
    );
  const organizationId = other.organization.id;
  const copy = { ...run, id: crypto.randomUUID(), status: 'completed' as const, organizationId };
  expect(await refused(db.insert(agentRuns).values(copy))).toBe('agent_runs_conversation_fk');
  expect(
    await refused(
      db.insert(runEvents).values({
        organizationId,
        workspaceId: run.workspaceId,
        runId,
        seq: 1,
        attempt: 1,
        data: '{}',
      }),
    ),
  ).toBe('run_events_run_fk');
});

test('a later question carries the earlier exchange, tool call with its result', async () => {
  const { at, conversation, runId } = await ask('first');
  const { run, calls } = world.deps(
    [
      { steps: [call('current_time')] },
      { steps: [{ text: 'noon' }] },
      { steps: [{ text: 'still noon' }] },
    ],
    { tools: [currentTimeTool] },
  );
  await executeRun(run, runId);
  const next = await askQuestion(
    conversations(),
    at.analyst,
    at.workspaceId,
    conversation.id,
    'second',
  );
  await executeRun(run, next.id);

  const sent = calls[2]?.messages ?? [];
  expect(sent.map((message) => message.role)).toEqual([
    'user',
    'assistant',
    'tool',
    'assistant',
    'user',
  ]);
  expect(sent[2]?.toolCallId).toBe(sent[1]?.toolCalls?.[0]?.id ?? '');
});

test('a conversation has one active run, also when two questions race', async () => {
  const { at, conversation, runId } = await ask();
  const again = () =>
    askQuestion(conversations(), at.analyst, at.workspaceId, conversation.id, 'again');
  await expect(again()).rejects.toMatchObject({ status: 409, code: 'RUN_ACTIVE' });
  await cancelRun(
    { db: world.database.db, announcer: silentAnnouncer },
    at.analyst,
    at.workspaceId,
    runId,
  );
  const raced = await Promise.allSettled([again(), again()]);
  expect(raced.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
});

test('two processes cannot both move one run to an end state (R1)', async () => {
  for (let round = 0; round < 3; round++) {
    const { runId } = await ask();
    await claimRun(world.database.db, runId, { leaseMs: 60_000, maxAttempts: 3 });
    const contenders = ['completed', 'cancelled', 'failed'].map((status) =>
      Bun.spawn(
        [
          'bun',
          `${import.meta.dir}/../../test/end-run.process.ts`,
          world.database.url,
          runId,
          status,
        ],
        { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' },
      ),
    );
    const outputs = contenders.map((child) => child.stdout.getReader());
    const text = new TextDecoder();
    const line = async (i: number) => text.decode((await outputs[i]?.read())?.value).trim();
    for (const i of contenders.keys()) expect(await line(i)).toBe('ready');
    for (const child of contenders) {
      child.stdin.write('go\n');
      child.stdin.flush();
    }
    const won = await Promise.all(contenders.map((_, i) => line(i)));
    await Promise.all(contenders.map((child) => child.exited));

    expect(won.filter((answer) => answer === 'true')).toHaveLength(1);
    const winner = ['completed', 'cancelled', 'failed'][won.indexOf('true')];
    expect((await world.stored(runId)).status).toBe(winner as 'completed');
    const ends = (await world.events(runId)).filter((event) => event.type.startsWith('run.'));
    expect(ends.map((event) => event.type)).toEqual([`run.${winner}`]);
  }
}, 60_000);

test('access removed in the middle of a run stops the next tool call (R3)', async () => {
  for (const remove of ['workspace', 'organization'] as const) {
    const { at, runId } = await ask();
    let runs = 0;
    const tool: RunTool = {
      ...currentTimeTool,
      run: async (_, context) => {
        runs++;
        const table = remove === 'workspace' ? workspaceMembers : organizationMembers;
        const column = remove === 'workspace' ? workspaceMembers.memberId : organizationMembers.id;
        await world.database.db.delete(table).where(eq(column, context.actor.memberId));
        return 'removed';
      },
    };
    const { run, calls } = world.deps(
      // Once in the same turn as the first call, once in a later turn.
      [{ steps: [call('current_time'), call('current_time')] }, { steps: [call('current_time')] }],
      { tools: [tool] },
    );
    await executeRun(run, runId);

    expect(runs).toBe(1);
    expect(calls).toHaveLength(1);
    expect(await world.stored(runId)).toMatchObject({
      status: 'failed',
      errorCode: 'access_lost',
    });
    await expect(getRun(run.db, at.analyst, at.workspaceId, runId)).resolves.toBeDefined();
  }
});

test('cancel aborts the model call (R5)', async () => {
  const { at, runId } = await ask();
  const { run, calls } = world.deps([{ steps: [{ text: 'Well' }, { delayMs: 60_000 }] }], {
    limits: { textBatchMs: 10 },
  });
  const attempt = executeRun(run, runId);
  await until(async () => (await world.events(runId)).length > 1);
  const cancelled = await cancelRun(run, at.analyst, at.workspaceId, runId);
  expect(cancelled.status).toBe('cancelled');
  await attempt;
  expect((calls[0]?.request as RequestInit | undefined)?.signal?.aborted).toBe(true);
  expect((await world.events(runId)).at(-1)?.type).toBe('run.cancelled');
  // Cancelling again changes nothing.
  expect((await cancelRun(run, at.analyst, at.workspaceId, runId)).status).toBe('cancelled');
});

/** A run whose tool runs a statement that takes minutes, on a customer database. */
async function cancelDuringQuery(
  type: 'postgresql' | 'sqlserver',
  running: () => Promise<number>,
  settings: Parameters<typeof data.input>[0],
  statement: string,
) {
  const at = await data.tenant();
  const deps = data.deps(
    { queryTimeoutMs: 120_000 },
    { parser: { url: process.env.TEST_SQL_PARSER_URL ?? 'http://127.0.0.1:58080' } },
  );
  const source = await createDataSource(
    deps,
    at.admin,
    at.workspaceId,
    data.input(settings, { type, tls: type === 'sqlserver' ? 'unverified' : 'off' }),
  );
  await data.sync(deps, at, source.id);
  await setAllowedTables(deps.db, at.admin, at.workspaceId, source.id, [
    { schema: 'shop', name: 'numbers' },
  ]);
  const tool: RunTool = {
    name: 'slow_query',
    description: 'Runs a slow query.',
    inputSchema: z.object({}),
    run: (_, context) =>
      executeQuery(deps, context.actor, context.workspaceId, source.id, statement, {
        signal: context.signal,
      }),
  };
  const started = await startConversation(
    { db: deps.db, enqueue: async () => {} },
    at.analyst,
    at.workspaceId,
    'slow',
  );
  const fake = world.deps([{ steps: [call('slow_query')] }], { tools: [tool], db: deps.db });
  const attempt = executeRun(fake.run, started.run.id);
  await until(async () => (await running()) > 0);
  await cancelRun(fake.run, at.analyst, at.workspaceId, started.run.id);
  await attempt;
  await until(async () => (await running()) === 0, 5000);
  expect(fake.calls).toHaveLength(1);
  const records = await deps.db
    .select()
    .from(queryExecutions)
    .where(eq(queryExecutions.dataSourceId, source.id));
  expect(records).toMatchObject([{ outcome: 'failed', errorCode: 'cancelled' }]);
}

const SLOW =
  'select count(*) from shop.numbers a, shop.numbers b, shop.numbers c where a.n + b.n + c.n < 0';

test('cancel aborts a running PostgreSQL query, and the server shows none running (R5)', async () => {
  await data.customer.admin.query(`
    create table shop.numbers (n int primary key);
    insert into shop.numbers select generate_series(1, 5000);
    analyze shop.numbers;
  `);
  await cancelDuringQuery(
    'postgresql',
    () => data.customer.running(),
    await data.customer.reader(),
    SLOW,
  );
}, 60_000);

test('cancel aborts a running SQL Server query, and the server shows none running (R5)', async () => {
  const server = await createSqlServerFixture();
  try {
    await server.run(`
      create table shop.numbers (n int primary key);
      insert into shop.numbers
        select top (5000) row_number() over (order by (select null))
        from sys.all_objects a cross join sys.all_objects b;
    `);
    await cancelDuringQuery('sqlserver', () => server.running(), await server.reader(), SLOW);
  } finally {
    await server.drop();
  }
}, 60_000);

test.each([
  ['time_limit', { timeLimitMs: 100 }, [{ steps: [{ delayMs: 60_000 }] }]],
  [
    'step_limit',
    { stepLimit: 2 },
    [{ steps: [call('current_time')] }, { steps: [call('current_time')] }],
  ],
  [
    'token_limit',
    { tokenLimit: 100 },
    [{ steps: [call('current_time')], usage: { promptTokens: 90, completionTokens: 20 } }],
  ],
] as const)('a run over its %s fails with a reason', async (code, limits, turns) => {
  const { runId } = await ask();
  const counted = counting();
  const { run } = world.deps(structuredClone(turns) as never, { tools: [counted.tool], limits });
  await executeRun(run, runId);
  const found = await world.stored(runId);
  expect(found).toMatchObject({ status: 'failed', errorCode: code });
  expect(found.errorMessage).toContain('stopped');
  if (code === 'token_limit') expect(counted.runs()).toBe(0);
});

test('a model failure ends the run with its code, and no model with the reason', async () => {
  const first = await ask();
  await executeRun(world.deps([{ steps: [{ fail: 'auth_failed' }] }]).run, first.runId);
  expect(await world.stored(first.runId)).toMatchObject({
    status: 'failed',
    errorCode: 'model_auth_failed',
  });
  const second = await ask();
  const { run } = world.deps([], {
    models: async () => {
      throw new AppError(409, 'NO_MODEL', 'No model is chosen.');
    },
  });
  await executeRun(run, second.runId);
  expect(await world.stored(second.runId)).toMatchObject({
    status: 'failed',
    errorCode: 'no_model',
    errorMessage: 'No model is chosen.',
  });
});

test('the model is told that a tool failed, never why', async () => {
  const { runId } = await ask();
  const { run, calls } = world.deps(
    [{ steps: [call('current_time')] }, { steps: [{ text: 'I could not.' }] }],
    {
      tools: [
        {
          ...currentTimeTool,
          run: async () => {
            throw new Error('password=hunter2');
          },
        },
      ],
    },
  );
  await executeRun(run, runId);
  expect(JSON.stringify(calls[1]?.messages)).toContain('The tool failed.');
  expect(JSON.stringify(calls[1]?.messages)).not.toContain('hunter2');
  expect(await world.events(runId)).toContainEqual(
    expect.objectContaining({ type: 'tool.finished', ok: false }),
  );
});

test('a dead attempt is replaced, can write no more, and attempts are capped (R2)', async () => {
  const { runId } = await ask();
  const { db } = world.database;
  const limits = { leaseMs: 1, maxAttempts: 2 };
  const first = await claimRun(db, runId, limits);
  await Bun.sleep(20);
  const jobs: number[] = [];
  const recover = () =>
    recoverRuns({
      db,
      announcer: silentAnnouncer,
      limits,
      enqueue: async (id, attempts) => {
        if (id === runId) jobs.push(attempts);
      },
    });
  await recover();
  expect(jobs).toEqual([1]);
  const second = await claimRun(db, runId, limits);
  expect(second?.attempts).toBe(2);
  expect(await appendEvent(db, runId, first?.claim ?? '', { type: 'text.delta', text: 'x' })).toBe(
    false,
  );
  await Bun.sleep(20);
  expect(await claimRun(db, runId, limits)).toBeUndefined();
  await recover();
  expect(await world.stored(runId)).toMatchObject({ status: 'failed', errorCode: 'worker_lost' });
  expect((await world.events(runId)).map((event) => [event.attempt, event.type])).toEqual([
    [1, 'attempt.started'],
    [2, 'attempt.started'],
    [2, 'run.failed'],
  ]);
});

test('a queued run whose job was lost is queued again', async () => {
  const { runId } = await ask();
  const jobs: string[] = [];
  const recover = (queuedStaleMs: number) =>
    recoverRuns({
      db: world.database.db,
      announcer: silentAnnouncer,
      limits: { maxAttempts: 3 },
      queuedStaleMs,
      enqueue: async (id) => {
        jobs.push(id);
      },
    });
  await recover(60_000);
  expect(jobs).not.toContain(runId);
  await recover(0);
  expect(jobs).toContain(runId);
});

test('a transcript or tool arguments that are not JSON leave the conversation readable', async () => {
  const answered = (args: string) =>
    JSON.stringify([
      {
        role: 'assistant',
        content: null,
        toolCalls: [{ id: 'a', type: 'function', function: { name: 'answer', arguments: args } }],
      },
    ]);
  for (const transcript of [
    'not json',
    '{"role":"assistant"}',
    '[null]',
    answered('{"limit": "cut o'),
    answered('null'),
  ]) {
    const { at, conversation, runId } = await ask();
    const { db } = world.database;
    await executeRun(world.deps([{ steps: [{ text: 'One.' }] }]).run, runId);
    await db.update(agentRuns).set({ transcript }).where(eq(agentRuns.id, runId));

    expect(await getRun(db, at.analyst, at.workspaceId, runId)).toMatchObject({
      askedBack: false,
      limited: false,
    });
    const read = await getConversation(db, at.analyst, at.workspaceId, conversation.id);
    expect(read.runs).toHaveLength(1);
    const next = await askQuestion(
      conversations(),
      at.analyst,
      at.workspaceId,
      conversation.id,
      'And now?',
    );
    await executeRun(world.deps([{ steps: [{ text: 'Two.' }] }]).run, next.id);
    expect(await world.stored(next.id)).toMatchObject({ status: 'completed', answer: 'Two.' });
  }
});
