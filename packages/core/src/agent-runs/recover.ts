import { agentRuns } from '@datapilot/db';
import { and, eq, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../access/load.ts';
import type { Announcer } from './announce.ts';
import { endRun } from './store.ts';

/** A queued run older than this has probably lost its job. */
const QUEUED_STALE_MS = 10_000;

export type Enqueue = (runId: string, attempts: number) => Promise<void>;

/**
 * Picks up what a dead process left (R2): a run whose attempt stopped reporting gets a new job,
 * or fails when it has had every attempt. A queued run whose job never arrived gets one too.
 */
export async function recoverRuns(deps: {
  db: Db;
  announcer: Announcer;
  enqueue: Enqueue;
  limits: { maxAttempts: number };
  queuedStaleMs?: number;
}): Promise<void> {
  const { db, announcer, enqueue, limits, queuedStaleMs = QUEUED_STALE_MS } = deps;
  const found = await db
    .select({ id: agentRuns.id, status: agentRuns.status, attempts: agentRuns.attempts })
    .from(agentRuns)
    .where(
      or(
        and(eq(agentRuns.status, 'running'), lt(agentRuns.leaseExpiresAt, sql`now()`)),
        and(
          eq(agentRuns.status, 'queued'),
          lt(agentRuns.createdAt, sql`now() - ${queuedStaleMs} * interval '1 millisecond'`),
        ),
      ),
    )
    .limit(500);
  for (const run of found) {
    if (run.status === 'queued' || run.attempts < limits.maxAttempts) {
      await enqueue(run.id, run.attempts);
      continue;
    }
    const ended = await endRun(
      db,
      run.id,
      {
        status: 'failed',
        code: 'worker_lost',
        message: `The run stopped unexpectedly ${run.attempts} times. Ask the question again.`,
      },
      { abandoned: true },
    );
    if (ended) await announcer.publish(run.id);
  }
}
