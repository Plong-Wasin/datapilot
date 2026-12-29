import { ModelError, type ModelErrorCode } from '@datapilot/ai';
import { agentRuns, type SeenTable } from '@datapilot/db';
import {
  type AnyTextAdapter,
  chat,
  EventType,
  type ModelMessage,
  maxIterations,
  toolDefinition,
} from '@tanstack/ai';
import { type AnyColumn, and, asc, desc, eq, lt, sql } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { type Db, loadActor, requireWorkspace } from '../access/load.ts';
import { AppError } from '../errors.ts';
import { openVersions } from '../knowledge/read.ts';
import type { Logger } from '../logger.ts';
import type { Announcer } from './announce.ts';
import { fitHistory, readTranscript } from './history.ts';
import { distinctTables, shareableRuns } from './shareable.ts';
import {
  type AgentRun,
  after,
  appendEvent,
  claimRun,
  cleanText,
  type Ending,
  endRun,
  owned,
} from './store.ts';
import type { RunTool, ToolContext } from './tools.ts';

export type RunLimits = {
  /** An attempt that has not reported for this long is taken to be dead. */
  leaseMs: number;
  /** How often it reports, and so the longest a cancel takes to reach it. */
  heartbeatMs: number;
  maxAttempts: number;
  /** For one attempt. */
  timeLimitMs: number;
  /** Model calls in one attempt. */
  stepLimit: number;
  /** Tool calls in one attempt: one model call may ask for any number. */
  toolCallLimit: number;
  /** Input and output tokens of the whole run. */
  tokenLimit: number;
  historyMaxChars: number;
  /** Text deltas are joined until one of these is reached. */
  textBatchMs: number;
  textBatchChars: number;
};

export const DEFAULT_RUN_LIMITS: RunLimits = {
  leaseMs: 15_000,
  heartbeatMs: 1000,
  maxAttempts: 3,
  timeLimitMs: 300_000,
  stepLimit: 12,
  toolCallLimit: 40,
  tokenLimit: 400_000,
  historyMaxChars: 100_000,
  textBatchMs: 100,
  textBatchChars: 200,
};

export type RunModel = {
  adapter: AnyTextAdapter;
  used: () => { provider: string; model: string } | undefined;
};

export type RunDeps = {
  db: Db;
  announcer: Announcer;
  logger: Logger;
  /** The model of one attempt, such as `modelsForRun`. */
  models: (actor: Actor, workspaceId: string) => Promise<RunModel>;
  tools: RunTool[];
  /** Built at each attempt: it may hold the date, in the workspace's time zone. */
  systemPrompt: (workspace: { timeZone: string }) => string;
  /**
   * The answer is only what a tool passes to `conclude`. Text the model writes besides is
   * neither shown nor kept, and a run that ends without an answer fails.
   */
  checkedAnswer?: boolean;
  limits: RunLimits;
};

const FAILURES = {
  access_lost: 'Your access to this workspace was removed, so the run stopped.',
  time_limit: 'The run took too long and was stopped. Try a narrower question.',
  step_limit: 'The run needed too many steps and was stopped. Try a narrower question.',
  token_limit: 'The run used too many tokens and was stopped. Try a narrower question.',
  internal: 'Something went wrong. Ask the question again.',
  no_answer: 'The model gave no answer that could be checked. Ask the question again.',
} as const;

type Stop = keyof typeof FAILURES | 'superseded';

const failed = (code: keyof typeof FAILURES): Ending => ({
  status: 'failed',
  code,
  message: FAILURES[code],
});

/** How long a stopped attempt waits for its model call and tools to let go. */
const STOP_GRACE_MS = 5000;

/** Collects the model messages of one attempt from its stream. */
function createTranscript() {
  const messages: ModelMessage[] = [];
  let text = '';
  let calls: NonNullable<ModelMessage['toolCalls']> = [];
  const flush = () => {
    if (!text && calls.length === 0) return;
    messages.push({
      role: 'assistant',
      content: text || null,
      ...(calls.length > 0 ? { toolCalls: calls } : {}),
    });
    text = '';
    calls = [];
  };
  return {
    text(delta: string) {
      text += delta;
    },
    call(id: string, name: string) {
      calls.push({ id, type: 'function', function: { name, arguments: '' } });
    },
    arguments(id: string, delta: string) {
      const call = calls.find((found) => found.id === id);
      if (call) call.function.arguments += delta;
    },
    result(toolCallId: string, content: string) {
      flush();
      messages.push({ role: 'tool', toolCallId, content });
    },
    finish() {
      flush();
      return messages;
    },
  };
}

/** Writes events one after another, joining text deltas into small batches. */
function createWriter(deps: RunDeps, runId: string, claim: string, stop: (reason: Stop) => void) {
  let buffer = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<unknown> = Promise.resolve();
  const append = (event: Parameters<typeof appendEvent>[3]) => {
    const written = chain.then(async () => {
      if (!(await appendEvent(deps.db, runId, claim, event))) {
        stop('superseded');
        return false;
      }
      await deps.announcer.publish(runId);
      return true;
    });
    chain = written.catch((error) => {
      deps.logger.error('run event not stored', { runId, error });
      stop('internal');
    });
    return written;
  };
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    const text = cleanText(buffer);
    buffer = '';
    if (text) append({ type: 'text.delta', text }).catch(() => {});
  };
  return {
    text(delta: string) {
      buffer += delta;
      if (buffer.length >= deps.limits.textBatchChars) flush();
      else timer ??= setTimeout(flush, deps.limits.textBatchMs);
    },
    event(event: Parameters<typeof appendEvent>[3]) {
      flush();
      return append(event);
    },
    async drain() {
      flush();
      await chain;
    },
  };
}

const WITHHELD =
  'This answer is withheld from you: the data it was about may no longer be shared. Query again if you need it.';

type Exchange = {
  messages: ModelMessage[];
  rowExecutionIds: string[];
  seenTables: SeenTable[];
  knowledgeVersionIds: string[];
};

/**
 * The conversation so far. What a run answered goes along only while everything it was about may
 * still go to a model: a data source can stop sharing rows, and a table can stop being allowed
 * (D4, D8), and while no knowledge its model saw is hidden from the actor (K9). `outdated` names
 * the items among it that have changed or been deprecated since.
 */
async function pastExchanges(db: Db, actor: Actor, run: AgentRun) {
  const found = await db
    .select({
      question: agentRuns.question,
      transcript: agentRuns.transcript,
      queryExecutionIds: agentRuns.queryExecutionIds,
      rowExecutionIds: agentRuns.rowExecutionIds,
      seenTables: agentRuns.seenTables,
      knowledgeVersionIds: agentRuns.contextKnowledgeVersionIds,
      createdAt: agentRuns.createdAt,
    })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.conversationId, run.conversationId),
        eq(agentRuns.status, 'completed'),
        lt(agentRuns.createdAt, sql`(select created_at from agent_runs where id = ${run.id})`),
      ),
    )
    .orderBy(desc(agentRuns.createdAt), asc(agentRuns.id))
    .limit(100);
  const shareable = await shareableRuns(db, found);
  const knowledge = await openVersions(db, actor, run.workspaceId, [
    ...new Set(found.flatMap((past) => past.knowledgeVersionIds)),
  ]);
  const exchanges = found.reverse().map((past): Exchange => {
    const question = { role: 'user' as const, content: past.question };
    const seenTables = shareable(past);
    // What was said from a definition of a database that has moved since is not said again.
    const usable = (id: string) => knowledge.get(id)?.moved === false;
    if (!seenTables || !past.knowledgeVersionIds.every(usable)) {
      const messages = [question, { role: 'assistant' as const, content: WITHHELD }];
      return { messages, rowExecutionIds: [], seenTables: [], knowledgeVersionIds: [] };
    }
    const messages = [question, ...readTranscript(past.transcript)];
    const { rowExecutionIds, knowledgeVersionIds } = past;
    return { messages, rowExecutionIds, seenTables, knowledgeVersionIds };
  });
  const outdated = (kept: Exchange[]) => [
    ...new Set(
      kept
        .flatMap((each) => each.knowledgeVersionIds)
        .flatMap((id) => {
          const version = knowledge.get(id);
          return version && !version.current ? [version.itemId] : [];
        }),
    ),
  ];
  return { exchanges, outdated };
}

/** Goes with the question, not with the system prompt, and holds ids only (K6). */
const outdatedNote = (itemIds: string[]) =>
  `[DataPilot: knowledge used earlier in this conversation has since changed or been deprecated (items ${itemIds.join(', ')}). Search knowledge again before relying on it.]\n\n`;

/** Appends to a list of ids on a run, once. */
const appended = (column: AnyColumn, ids: string[]) =>
  sql`${column} || coalesce((select jsonb_agg(added.id) from jsonb_array_elements(${JSON.stringify(ids)}::jsonb) as added(id) where not ${column} @> added.id), '[]'::jsonb)`;

/**
 * One attempt at an agent run: claim it, call the model and its tools, store what happens, and
 * end it. Does nothing when the run is not there to be taken.
 */
export async function executeRun(deps: RunDeps, runId: string): Promise<void> {
  const { db, limits, logger, announcer } = deps;
  const run = await claimRun(db, runId, limits);
  if (!run?.claim) return;
  const claim = run.claim;
  await announcer.publish(runId);

  const controller = new AbortController();
  const stop = (reason: Stop) => controller.abort(reason);
  const stopped = () => controller.signal.aborted;

  let beat = Date.now();
  const heartbeat = setInterval(async () => {
    try {
      const alive = await db
        .update(agentRuns)
        .set({ leaseExpiresAt: after(limits.leaseMs) })
        .where(owned(runId, claim))
        .returning({ id: agentRuns.id });
      // Cancelled, deleted, or taken by another attempt.
      if (alive.length === 0) stop('superseded');
      else beat = Date.now();
    } catch (error) {
      logger.warn('run heartbeat failed', { runId, error });
      if (Date.now() - beat > limits.leaseMs) stop('superseded');
    }
  }, limits.heartbeatMs);
  const deadline = setTimeout(() => stop('time_limit'), limits.timeLimitMs);

  const writer = createWriter(deps, runId, claim, stop);
  const mine = and(eq(agentRuns.id, runId), eq(agentRuns.claim, claim));

  /** The actor as they are now; stops the run when they may no longer query (R3). */
  async function currentActor(): Promise<Actor> {
    try {
      const actor = await loadActor(db, run?.authorUserId ?? '', run?.organizationId ?? '');
      await requireWorkspace(db, actor, run?.workspaceId ?? '', 'query.run');
      return actor;
    } catch (error) {
      if (error instanceof AppError) stop('access_lost');
      throw error;
    }
  }

  let tokens = run.inputTokens + run.outputTokens;
  let concluded: string | undefined;
  let toolCalls = 0;
  /** Those of the exchanges sent along, then those the tools show. */
  let seenTables: SeenTable[] = [];
  /** What the transcript keeps in place of a tool's result, by tool call. */
  const remembered = new Map<string, string>();

  const tools = deps.tools.map((tool) =>
    toolDefinition({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    }).server(async (input, execution) => {
      const toolCallId = execution?.toolCallId ?? crypto.randomUUID();
      const named = { toolCallId, name: tool.name };
      // One turn can hold calls after the one that answered.
      if (concluded !== undefined) throw new Error('The run has its answer.');
      const actor = await currentActor();
      if (tokens >= limits.tokenLimit) stop('token_limit');
      if (++toolCalls > limits.toolCallLimit) stop('step_limit');
      if (stopped() || !(await writer.event({ type: 'tool.started', ...named }))) {
        throw new Error('The run stopped.');
      }
      const context: ToolContext = {
        actor,
        workspaceId: run.workspaceId,
        conversationId: run.conversationId,
        runId,
        conclude: (given) => {
          concluded = given;
        },
        signal: controller.signal,
        addQueryExecution: async (id) => {
          await db
            .update(agentRuns)
            .set({
              queryExecutionIds: sql`${agentRuns.queryExecutionIds} || ${JSON.stringify([id])}::jsonb`,
            })
            .where(mine);
        },
        addRowExecution: async (id) => {
          await db
            .update(agentRuns)
            .set({
              rowExecutionIds: sql`${agentRuns.rowExecutionIds} || ${JSON.stringify([id])}::jsonb`,
            })
            .where(mine);
        },
        addSeenTables: async (tables) => {
          seenTables = distinctTables([...seenTables, ...tables]);
          await db.update(agentRuns).set({ seenTables }).where(mine);
        },
        addSeenKnowledge: async (ids) => {
          await db
            .update(agentRuns)
            .set({
              contextKnowledgeVersionIds: appended(agentRuns.contextKnowledgeVersionIds, [
                ...new Set(ids),
              ]),
            })
            .where(mine);
        },
        addKnowledgeVersion: async (id) => {
          await db
            .update(agentRuns)
            .set({
              knowledgeVersionIds: appended(agentRuns.knowledgeVersionIds, [id]),
              contextKnowledgeVersionIds: appended(agentRuns.contextKnowledgeVersionIds, [id]),
            })
            .where(mine);
        },
      };
      try {
        const output = await tool.run(input, context);
        if (tool.remember) {
          remembered.set(toolCallId, JSON.stringify(tool.remember(output as object)));
        }
        await writer.event({ type: 'tool.finished', ...named, ok: true });
        return output;
      } catch (error) {
        await writer.event({ type: 'tool.finished', ...named, ok: false });
        if (error instanceof AppError) throw error;
        logger.error('tool failed', { runId, tool: tool.name, error });
        throw new Error('The tool failed.');
      }
    }),
  );

  let model: RunModel | undefined;
  const transcript = createTranscript();
  let answer = '';
  let failure: Ending | undefined;
  let modelCalls = 0;

  /** Records which model answered (R4). */
  async function recordModel() {
    const used = model?.used();
    if (used) await db.update(agentRuns).set(used).where(mine);
  }

  async function converse() {
    const actor = await currentActor();
    model = await deps.models(actor, run?.workspaceId ?? '');
    const { timeZone } = await requireWorkspace(db, actor, run?.workspaceId ?? '', 'query.run');
    const history = await pastExchanges(db, actor, run as AgentRun);
    const past = fitHistory(history.exchanges, limits.historyMaxChars);
    const outdated = history.outdated(past);
    // An answer may repeat what an earlier one said, so it is about the same rows and tables.
    seenTables = distinctTables(past.flatMap((each) => each.seenTables));
    await db
      .update(agentRuns)
      .set({
        rowExecutionIds: [...new Set(past.flatMap((each) => each.rowExecutionIds))],
        seenTables,
        contextKnowledgeVersionIds: [...new Set(past.flatMap((each) => each.knowledgeVersionIds))],
        timeZone,
      })
      .where(mine);
    const messages = [
      ...past.flatMap((each) => each.messages),
      {
        role: 'user',
        content: `${outdated.length ? outdatedNote(outdated) : ''}${run?.question ?? ''}`,
      },
    ];
    if (stopped()) return;
    let textEnded = false;
    const stream = chat({
      adapter: model.adapter,
      messages: messages as never,
      systemPrompts: [deps.systemPrompt({ timeZone })],
      tools,
      toolExecution: 'sequential',
      agentLoopStrategy: (state) =>
        concluded === undefined && maxIterations(limits.stepLimit)(state),
      abortController: controller,
      threadId: run?.conversationId ?? '',
      runId,
      // Errors are stored with the run; the library's own logging could repeat provider text.
      debug: false,
      middleware: [
        {
          onIteration() {
            modelCalls += 1;
          },
          async onUsage(_, usage) {
            tokens += usage.promptTokens + usage.completionTokens;
            await db
              .update(agentRuns)
              .set({
                inputTokens: sql`${agentRuns.inputTokens} + ${usage.promptTokens}`,
                outputTokens: sql`${agentRuns.outputTokens} + ${usage.completionTokens}`,
              })
              .where(mine);
          },
        },
      ],
    });
    for await (const chunk of stream) {
      if (stopped()) break;
      switch (chunk.type) {
        case EventType.TEXT_MESSAGE_CONTENT: {
          if (deps.checkedAnswer) break;
          const delta = textEnded && answer ? `\n\n${chunk.delta}` : chunk.delta;
          textEnded = false;
          answer += delta;
          transcript.text(chunk.delta);
          writer.text(delta);
          break;
        }
        case EventType.TEXT_MESSAGE_END:
          textEnded = true;
          break;
        case EventType.TOOL_CALL_START:
          transcript.call(chunk.toolCallId, chunk.toolCallName);
          break;
        case EventType.TOOL_CALL_ARGS:
          transcript.arguments(chunk.toolCallId, chunk.delta);
          break;
        case EventType.TOOL_CALL_RESULT:
          transcript.result(
            chunk.toolCallId,
            remembered.get(chunk.toolCallId) ?? String(chunk.content),
          );
          break;
        case EventType.RUN_ERROR: {
          const error = new ModelError((chunk.code as ModelErrorCode | undefined) ?? 'failed');
          failure = { status: 'failed', code: `model_${error.code}`, message: error.message };
          break;
        }
      }
    }
  }

  const aborted = new Promise<void>((resolve) => {
    controller.signal.addEventListener('abort', () => resolve(), { once: true });
  });
  const work = converse().catch((error) => {
    if (stopped()) return;
    if (error instanceof AppError) {
      failure = { status: 'failed', code: error.code.toLowerCase(), message: error.message };
    } else {
      logger.error('run failed', { runId, error });
      failure = failed('internal');
    }
  });

  try {
    await Promise.race([work, aborted]);
    if (stopped()) {
      // A tool that ignores the signal must not keep the run open.
      await Promise.race([work, Bun.sleep(STOP_GRACE_MS)]);
    }
    await writer.drain();
    await recordModel();
    const reason = stopped() ? (controller.signal.reason as Stop) : undefined;
    // Cancelled or taken over: whoever did that wrote the state.
    if (reason === 'superseded') return;
    const messages = transcript.finish();
    // The model's last word was a tool call, so the loop was cut short.
    const cut = messages.at(-1)?.role === 'tool' && modelCalls >= limits.stepLimit;
    const given = deps.checkedAnswer ? concluded : cleanText(answer);
    const ending: Ending = reason
      ? failed(reason)
      : (failure ??
        (given === undefined || (cut && concluded === undefined)
          ? failed(cut ? 'step_limit' : 'no_answer')
          : {
              status: 'completed',
              answer: cleanText(given),
              transcript: JSON.stringify(messages),
            }));
    if (await endRun(db, runId, ending, { claim })) await announcer.publish(runId);
  } finally {
    clearInterval(heartbeat);
    clearTimeout(deadline);
  }
}
