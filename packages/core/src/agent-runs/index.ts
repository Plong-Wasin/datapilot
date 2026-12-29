import type { StoredRunEvent } from '@datapilot/contracts';
import {
  agentRuns,
  conversations,
  dataSources,
  queryExecutions,
  queryResults,
  runEvents,
} from '@datapilot/db';
import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { notFound, parseId } from '../access/errors.ts';
import { type Db, loadActor, requireWorkspace } from '../access/load.ts';
import type { Announcer } from './announce.ts';
import { type AgentRun, endRun } from './store.ts';

export * from './announce.ts';
export * from './execute.ts';
export * from './history.ts';
export * from './recover.ts';
export { type AgentRun, endRun } from './store.ts';
export * from './tools.ts';

/** The tool call that ended a completed run. */
function lastCall({ status, transcript }: AgentRun) {
  if (status !== 'completed' || !transcript) return undefined;
  const messages = JSON.parse(transcript) as {
    toolCalls?: { function: { name: string; arguments: string } }[];
  }[];
  const last = messages.findLast((message) => message.toolCalls?.length);
  return last?.toolCalls?.at(-1)?.function;
}

/** Whether the run ended with a question back to the member (the `ask_person` tool). */
const askedBack = (run: AgentRun) => lastCall(run)?.name === 'ask_person';

/** Whether the run ended by saying what it cannot answer (`answer` with a `limit`). */
function limited(run: AgentRun) {
  const call = lastCall(run);
  if (call?.name !== 'answer') return false;
  return Boolean((JSON.parse(call.arguments || '{}') as { limit?: string }).limit);
}

/** What the member sees of a run. */
export const runDetails = (run: AgentRun) => ({
  id: run.id,
  conversationId: run.conversationId,
  status: run.status,
  question: run.question,
  answer: run.answer,
  askedBack: askedBack(run),
  limited: limited(run),
  error: run.errorCode ? { code: run.errorCode, message: run.errorMessage ?? '' } : null,
  provider: run.provider,
  model: run.model,
  inputTokens: run.inputTokens,
  outputTokens: run.outputTokens,
  knowledgeVersionIds: run.knowledgeVersionIds,
  queryExecutionIds: run.queryExecutionIds,
  createdAt: run.createdAt,
  finishedAt: run.finishedAt,
});

/** The run, for the author of its conversation while they may still query. Else 404 or 403. */
async function requireRun(db: Db, actor: Actor, workspaceId: string, runId: string) {
  const workspace = await requireWorkspace(db, actor, workspaceId, 'query.run');
  const [found] = await db
    .select({ run: agentRuns })
    .from(agentRuns)
    .innerJoin(conversations, eq(conversations.id, agentRuns.conversationId))
    .where(
      and(
        eq(agentRuns.id, parseId(runId)),
        eq(agentRuns.organizationId, actor.organizationId),
        eq(agentRuns.workspaceId, workspace.id),
        eq(conversations.authorUserId, actor.userId),
      ),
    );
  if (!found) throw notFound();
  return found.run;
}

export async function getRun(db: Db, actor: Actor, workspaceId: string, runId: string) {
  return runDetails(await requireRun(db, actor, workspaceId, runId));
}

/**
 * The statements a run sent, with the data source each went to. SQL is shown to the author while
 * they may query (Q8); `resultId` is null once the rows are gone.
 */
export async function listRunQueries(db: Db, actor: Actor, workspaceId: string, runId: string) {
  const run = await requireRun(db, actor, workspaceId, runId);
  if (run.queryExecutionIds.length === 0) return [];
  const found = await db
    .select({
      executionId: queryExecutions.id,
      sql: queryExecutions.sql,
      tables: queryExecutions.tables,
      outcome: queryExecutions.outcome,
      resultId: queryResults.id,
      dataSource: { id: dataSources.id, name: dataSources.name, sample: dataSources.sample },
    })
    .from(queryExecutions)
    .innerJoin(dataSources, eq(dataSources.id, queryExecutions.dataSourceId))
    .leftJoin(queryResults, eq(queryResults.executionId, queryExecutions.id))
    .where(
      and(
        inArray(queryExecutions.id, run.queryExecutionIds),
        eq(queryExecutions.workspaceId, run.workspaceId),
      ),
    )
    .orderBy(asc(queryExecutions.createdAt));
  return found;
}

/** Ends the run at once. Its worker sees that at its next report and stops what it runs (R5). */
export async function cancelRun(
  deps: { db: Db; announcer: Announcer },
  actor: Actor,
  workspaceId: string,
  runId: string,
) {
  const run = await requireRun(deps.db, actor, workspaceId, runId);
  if (await endRun(deps.db, run.id, { status: 'cancelled' })) {
    await deps.announcer.publish(run.id);
  }
  return getRun(deps.db, actor, workspaceId, run.id);
}

/** How often a follower looks for events when no announcement wakes it. */
const DEFAULT_POLL_MS = 1000;

/**
 * The events of a run after sequence number `after`, then the new ones until the run ends.
 * It listens before it reads, so that no event falls between (R5). Yields `null` on a quiet
 * round, so that the caller can keep its connection alive. Access is checked before the
 * promise resolves and again each round.
 */
export async function followRun(
  deps: { db: Db; announcer: Announcer; pollMs?: number },
  who: Actor,
  workspaceId: string,
  runId: string,
  options: { after?: number; signal?: AbortSignal } = {},
): Promise<AsyncGenerator<StoredRunEvent | null>> {
  const { db, announcer, pollMs = DEFAULT_POLL_MS } = deps;
  const { signal } = options;
  const first = await requireRun(db, who, workspaceId, runId);

  async function* follow() {
    let cursor = options.after ?? 0;
    let woken = false;
    let wake = () => {
      woken = true;
    };
    const unsubscribe = await announcer.subscribe(first.id, () => wake());
    const onAbort = () => wake();
    signal?.addEventListener('abort', onAbort);
    try {
      while (!signal?.aborted) {
        woken = false;
        const actor = await loadActor(db, who.userId, who.organizationId);
        // Read before the events: an ended run has its last event stored already.
        const { status } = await requireRun(db, actor, workspaceId, first.id);
        const rows = await db
          .select()
          .from(runEvents)
          .where(and(eq(runEvents.runId, first.id), gt(runEvents.seq, cursor)))
          .orderBy(asc(runEvents.seq))
          .limit(500);
        for (const { seq, attempt, data } of rows) {
          cursor = seq;
          yield { seq, attempt, event: JSON.parse(data) } satisfies StoredRunEvent;
        }
        if (rows.length === 500) continue;
        if (status !== 'queued' && status !== 'running') return;
        if (rows.length === 0) yield null;
        if (woken || signal?.aborted) continue;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, pollMs);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wake = () => {
          woken = true;
        };
      }
    } finally {
      signal?.removeEventListener('abort', onAbort);
      unsubscribe();
    }
  }
  return follow();
}
