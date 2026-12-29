// The only writers of a run's state and events. Every write is a compare-and-set on the run's
// row, whose lock also puts the sequence numbers in commit order.
import type { RunEvent } from '@datapilot/contracts';
import { agentRuns, conversations, runEvents } from '@datapilot/db';
import { and, eq, inArray, lt, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../access/load.ts';

export type AgentRun = typeof agentRuns.$inferSelect;

export const after = (ms: number) => sql`now() + ${ms} * interval '1 millisecond'`;

/** Text the database and a model can both hold. */
export const cleanText = (text: string) => text.replaceAll('\0', '').toWellFormed();

/** The attempt `claim` names, while its run is still running. */
export const owned = (runId: string, claim: string) =>
  and(eq(agentRuns.id, runId), eq(agentRuns.claim, claim), eq(agentRuns.status, 'running'));

async function insertEvent(tx: Tx, run: AgentRun, event: RunEvent) {
  await tx.insert(runEvents).values({
    organizationId: run.organizationId,
    workspaceId: run.workspaceId,
    runId: run.id,
    seq: run.lastSeq,
    attempt: run.attempts,
    data: JSON.stringify(event),
  });
}

/** False when the attempt no longer owns a running run: it must stop. */
export function appendEvent(
  db: Db,
  runId: string,
  claim: string,
  event: RunEvent,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [run] = await tx
      .update(agentRuns)
      .set({ lastSeq: sql`${agentRuns.lastSeq} + 1` })
      .where(owned(runId, claim))
      .returning();
    if (run) await insertEvent(tx, run, event);
    return run !== undefined;
  });
}

/**
 * Takes a queued run, or one whose attempt stopped reporting, as a new attempt. Undefined when
 * another attempt holds it, it has ended, or it has no attempt left.
 */
export function claimRun(
  db: Db,
  runId: string,
  limits: { leaseMs: number; maxAttempts: number },
): Promise<AgentRun | undefined> {
  return db.transaction(async (tx) => {
    const [run] = await tx
      .update(agentRuns)
      .set({
        status: 'running',
        claim: crypto.randomUUID(),
        attempts: sql`${agentRuns.attempts} + 1`,
        leaseExpiresAt: after(limits.leaseMs),
        startedAt: sql`coalesce(${agentRuns.startedAt}, now())`,
        lastSeq: sql`${agentRuns.lastSeq} + 1`,
      })
      .where(
        and(
          eq(agentRuns.id, runId),
          lt(agentRuns.attempts, limits.maxAttempts),
          or(
            eq(agentRuns.status, 'queued'),
            and(eq(agentRuns.status, 'running'), lt(agentRuns.leaseExpiresAt, sql`now()`)),
          ),
        ),
      )
      .returning();
    if (run) await insertEvent(tx, run, { type: 'attempt.started' });
    return run;
  });
}

export type Ending =
  | { status: 'completed'; answer: string; transcript: string }
  | { status: 'failed'; code: string; message: string }
  | { status: 'cancelled' };

/**
 * Moves a run to an end state, once (R1). With `claim`, only that attempt may; with `abandoned`,
 * only while nobody holds the lease. Answers whether this call ended it.
 */
export function endRun(
  db: Db,
  runId: string,
  ending: Ending,
  only: { claim?: string; abandoned?: boolean } = {},
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [run] = await tx
      .update(agentRuns)
      .set({
        status: ending.status,
        finishedAt: sql`now()`,
        leaseExpiresAt: null,
        lastSeq: sql`${agentRuns.lastSeq} + 1`,
        ...(ending.status === 'completed'
          ? { answer: ending.answer, transcript: ending.transcript }
          : {}),
        ...(ending.status === 'failed'
          ? { errorCode: ending.code, errorMessage: ending.message }
          : {}),
      })
      .where(
        and(
          eq(agentRuns.id, runId),
          inArray(agentRuns.status, ['queued', 'running']),
          only.claim ? eq(agentRuns.claim, only.claim) : undefined,
          only.abandoned ? lt(agentRuns.leaseExpiresAt, sql`now()`) : undefined,
        ),
      )
      .returning();
    if (!run) return false;
    await insertEvent(
      tx,
      run,
      ending.status === 'failed'
        ? { type: 'run.failed', code: ending.code, message: ending.message }
        : { type: `run.${ending.status}` },
    );
    await tx
      .update(conversations)
      .set({ updatedAt: sql`now()` })
      .where(eq(conversations.id, run.conversationId));
    return true;
  });
}
