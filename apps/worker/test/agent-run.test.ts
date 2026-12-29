import { afterAll, beforeAll, expect, test } from 'bun:test';
import { AGENT_RUN_JOB_OPTIONS, AGENT_RUN_QUEUE, agentRunJobId } from '@datapilot/contracts';
import { createRedisAnnouncer, recoverRuns } from '@datapilot/core';
import { agentRuns, runEvents } from '@datapilot/db';
import {
  createAgentRun,
  createConversation,
  createMember,
  createOrganization,
  createTestDatabase,
  createWorkspace,
  createWorkspaceMember,
  type TestDatabase,
  testRedisUrl,
  unique,
} from '@datapilot/db/testing';
import { Queue } from 'bullmq';
import { asc, eq } from 'drizzle-orm';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
}, 60_000);
afterAll(() => database?.drop());

async function queuedRun() {
  const { db } = database;
  const organization = await createOrganization(db);
  const workspace = await createWorkspace(db, organization.id);
  const member = await createMember(db, organization.id);
  const place = { organizationId: organization.id, workspaceId: workspace.id };
  await createWorkspaceMember(db, { ...place, memberId: member.id, role: 'analyst' });
  const conversation = await createConversation(db, { ...place, authorUserId: member.userId });
  return createAgentRun(db, conversation);
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const end = Date.now() + 20_000;
  while (true) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > end) throw new Error('timed out waiting');
    await Bun.sleep(50);
  }
}

/** A queue of its own, worker processes to kill, and the recovery a live worker runs. */
function setup() {
  const prefix = unique('datapilot-test');
  const queue = new Queue(AGENT_RUN_QUEUE, { connection: { url: testRedisUrl() }, prefix });
  const announcer = createRedisAnnouncer(testRedisUrl(), { prefix });
  const workers: ReturnType<typeof Bun.spawn>[] = [];
  const enqueue = async (runId: string, attempts: number) => {
    await queue.add(
      AGENT_RUN_QUEUE,
      { runId },
      { ...AGENT_RUN_JOB_OPTIONS, jobId: agentRunJobId(runId, attempts) },
    );
  };
  return {
    enqueue,
    start(model: 'hang' | 'answer') {
      const script = `${import.meta.dir}/agent-run.process.ts`;
      const worker = Bun.spawn(['bun', script, database.url, testRedisUrl(), prefix, model], {
        stdout: 'ignore',
        stderr: 'inherit',
      });
      workers.push(worker);
      return worker;
    },
    recover: () =>
      recoverRuns({
        db: database.db,
        announcer,
        enqueue,
        limits: { maxAttempts: 3 },
        queuedStaleMs: 60_000,
      }),
    async close() {
      for (const worker of workers) worker.kill('SIGKILL');
      announcer.close();
      await queue.obliterate({ force: true });
      await queue.close();
    },
  };
}

const stored = async (runId: string) => {
  const [found] = await database.db.select().from(agentRuns).where(eq(agentRuns.id, runId));
  if (!found) throw new Error('no such run');
  return found;
};

const expired = async (runId: string) => {
  await until(
    () => stored(runId),
    (run) => (run.leaseExpiresAt?.getTime() ?? 0) < Date.now() - 200,
  );
};

const attemptStarted = (runId: string, attempts: number) =>
  until(
    () => stored(runId),
    (run) => run.status === 'running' && run.attempts === attempts,
  );

test('a killed worker’s run is retried, then failed with a reason, and never stays running', async () => {
  const queue = setup();
  try {
    const { id } = await queuedRun();
    await queue.enqueue(id, 0);
    for (let attempt = 1; attempt <= 3; attempt++) {
      const worker = queue.start('hang');
      await attemptStarted(id, attempt);
      worker.kill('SIGKILL');
      await worker.exited;
      await expired(id);
      await queue.recover();
    }
    expect(await stored(id)).toMatchObject({
      status: 'failed',
      attempts: 3,
      errorCode: 'worker_lost',
      errorMessage: 'The run stopped unexpectedly 3 times. Ask the question again.',
    });
    const events = await database.db
      .select()
      .from(runEvents)
      .where(eq(runEvents.runId, id))
      .orderBy(asc(runEvents.seq));
    expect(events.map((event) => [event.attempt, JSON.parse(event.data).type])).toEqual([
      [1, 'attempt.started'],
      [2, 'attempt.started'],
      [3, 'attempt.started'],
      [3, 'run.failed'],
    ]);
  } finally {
    await queue.close();
  }
}, 90_000);

test('the next worker finishes a killed worker’s run as a new attempt', async () => {
  const queue = setup();
  try {
    const { id } = await queuedRun();
    await queue.enqueue(id, 0);
    const worker = queue.start('hang');
    await attemptStarted(id, 1);
    worker.kill('SIGKILL');
    await worker.exited;
    await expired(id);
    queue.start('answer');
    await queue.recover();
    const run = await until(
      () => stored(id),
      (found) => found.status !== 'running',
    );
    expect(run).toMatchObject({ status: 'completed', attempts: 2, answer: 'done' });
  } finally {
    await queue.close();
  }
}, 60_000);
