// A search through a data source's schema that ends in proposals (K2: a person approves them).
import { randomUUID } from 'node:crypto';
import { ModelError } from '@datapilot/ai';
import type { SchemaObject } from '@datapilot/connectors';
import type { DiscoveryLanguage } from '@datapilot/contracts';
import { knowledgeDiscoveries, user } from '@datapilot/db';
import { and, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { notFound, parseId } from '../access/errors.ts';
import { changeOrganization, type Db, loadActor } from '../access/load.ts';
import type { RunModel } from '../agent-runs/execute.ts';
import { recordAudit } from '../audit/index.ts';
import { allowedObjects, type DataDeps } from '../data-sources/index.ts';
import { AppError } from '../errors.ts';
import { referencedSource } from '../knowledge/content.ts';
import { knownSubjects, type ProposalContent, proposeKnowledge } from '../knowledge/propose.ts';
import { requireScope } from '../knowledge/read.ts';
import { recordUsage } from '../usage/index.ts';
import { inferRelationships } from './infer.ts';
import { askModel, type Described, readAnswer } from './model.ts';
import { FIXED } from './text.ts';

export type DiscoveryLimits = {
  maxTables: number;
  tablesPerCall: number;
  /** Input and output tokens of one discovery. Checked between calls. */
  maxTokens: number;
  timeLimitMs: number;
  /** A reviewer has to read them all. */
  maxProposals: number;
  heartbeatMs: number;
  /** A discovery that has not reported for this long is taken to be dead. */
  staleMs: number;
};

export const DEFAULT_DISCOVERY_LIMITS: DiscoveryLimits = {
  maxTables: 200,
  tablesPerCall: 10,
  maxTokens: 300_000,
  timeLimitMs: 600_000,
  maxProposals: 50,
  heartbeatMs: 2000,
  staleMs: 60_000,
};

export type DiscoveryDeps = DataDeps & {
  /** The model of one discovery, such as `modelsForRun` for the task `discovery`. */
  models: (actor: Actor, workspaceId: string) => Promise<RunModel>;
  discoveryLimits?: Partial<DiscoveryLimits>;
};

/** Where a requested discovery is handed to the worker. The job holds the id only. */
export type DiscoveryQueue = { enqueue: (discoveryId: string) => Promise<void> };

export type DiscoveryProgress = {
  language: DiscoveryLanguage;
  tables: number;
  modelCalls: number;
  proposed: number;
  /** Already approved, waiting or turned down. */
  known: number;
  /** Model output that did not fit. */
  dropped: number;
  stoppedBy?: 'tables' | 'tokens' | 'time';
};

/** A queued discovery this old has lost its job. */
const QUEUED_STALE_MS = 3_600_000;
const OPEN = ['queued', 'running'] as const;

const limitsOf = (deps: DiscoveryDeps) => ({
  ...DEFAULT_DISCOVERY_LIMITS,
  ...deps.discoveryLimits,
});

const olderThan = (ms: number) => sql`now() - ${ms} * interval '1 millisecond'`;

const batches = <T>(list: T[], size: number) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, index) =>
    list.slice(index * size, (index + 1) * size),
  );

/** `undefined` when the organization chose no model: relationships need none. */
async function chosenModel(deps: DiscoveryDeps, actor: Actor, workspaceId: string) {
  try {
    return await deps.models(actor, workspaceId);
  } catch (error) {
    if (error instanceof AppError && error.code === 'NO_MODEL') return undefined;
    throw error;
  }
}

/** The data source, for someone who may write knowledge of its workspace. */
async function writable(db: Db, actor: Actor, workspaceId: string, dataSourceId: string) {
  await requireScope(db, actor, workspaceId, 'knowledge.write');
  return referencedSource({ db }, actor, { workspaceId }, dataSourceId);
}

async function tablesOf(db: Db, dataSourceId: string) {
  const allowed = await allowedObjects(db, dataSourceId);
  if (allowed.length === 0) {
    throw new AppError(409, 'NO_ALLOWED_TABLES', 'Allow at least one table first');
  }
  return allowed;
}

/** What a discovery would look at, before it is started. */
export async function estimateDiscovery(
  deps: DiscoveryDeps,
  actor: Actor,
  workspaceId: string,
  dataSourceId: string,
) {
  const source = await writable(deps.db, actor, workspaceId, dataSourceId);
  const limits = limitsOf(deps);
  const tables = (await tablesOf(deps.db, source.id)).slice(0, limits.maxTables);
  const model = await chosenModel(deps, actor, workspaceId);
  return {
    tables: tables.length,
    modelCalls: model ? batches(tables, limits.tablesPerCall).length : 0,
  };
}

/** Closes discoveries whose worker or job is gone, so that they block nothing for ever. */
async function expireStale(deps: DiscoveryDeps, dataSourceId: string) {
  await deps.db
    .update(knowledgeDiscoveries)
    .set({
      status: 'failed',
      claim: null,
      finishedAt: sql`now()`,
      errorCode: 'abandoned',
      errorMessage: 'The discovery stopped before it finished. Start it again.',
    })
    .where(
      and(
        eq(knowledgeDiscoveries.dataSourceId, dataSourceId),
        or(
          and(
            eq(knowledgeDiscoveries.status, 'running'),
            lt(knowledgeDiscoveries.heartbeatAt, olderThan(3 * limitsOf(deps).staleMs)),
          ),
          and(
            eq(knowledgeDiscoveries.status, 'queued'),
            lt(knowledgeDiscoveries.createdAt, olderThan(QUEUED_STALE_MS)),
          ),
        ),
      ),
    );
}

const isDuplicate = (error: unknown) =>
  [error, (error as { cause?: unknown }).cause].some(
    (item) => (item as { code?: string } | undefined)?.code === '23505',
  );

export async function requestDiscovery(
  deps: DiscoveryDeps,
  queue: DiscoveryQueue,
  actor: Actor,
  workspaceId: string,
  dataSourceId: string,
  language: DiscoveryLanguage = 'en',
) {
  const source = await writable(deps.db, actor, workspaceId, dataSourceId);
  await tablesOf(deps.db, source.id);
  await expireStale(deps, source.id);
  const id = randomUUID();
  try {
    await changeOrganization(deps.db, actor, async (tx, current) => {
      await requireScope(tx, current, workspaceId, 'knowledge.write');
      await tx.insert(knowledgeDiscoveries).values({
        id,
        organizationId: source.organizationId,
        workspaceId: source.workspaceId,
        dataSourceId: source.id,
        requestedByUserId: current.userId,
        progress: { language },
      });
      await recordAudit(tx, current, {
        action: 'knowledge_discovery.started',
        targetType: 'knowledge_discovery',
        targetId: id,
        workspaceId: source.workspaceId,
      });
    });
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    throw new AppError(
      409,
      'DISCOVERY_IN_PROGRESS',
      'A discovery of this data source is already running',
    );
  }
  try {
    await queue.enqueue(id);
  } catch {
    const message = 'The discovery could not be queued. Try again shortly.';
    await deps.db
      .update(knowledgeDiscoveries)
      .set({
        status: 'failed',
        finishedAt: sql`now()`,
        errorCode: 'queue_unavailable',
        errorMessage: message,
      })
      .where(eq(knowledgeDiscoveries.id, id));
    throw new AppError(503, 'QUEUE_UNAVAILABLE', message);
  }
  return { id };
}

/** Newest first. */
export async function listDiscoveries(
  deps: DiscoveryDeps,
  actor: Actor,
  workspaceId: string,
  dataSourceId: string,
) {
  const source = await writable(deps.db, actor, workspaceId, dataSourceId);
  await expireStale(deps, source.id);
  const rows = await deps.db
    .select({
      id: knowledgeDiscoveries.id,
      status: knowledgeDiscoveries.status,
      progress: knowledgeDiscoveries.progress,
      errorCode: knowledgeDiscoveries.errorCode,
      errorMessage: knowledgeDiscoveries.errorMessage,
      provider: knowledgeDiscoveries.provider,
      model: knowledgeDiscoveries.model,
      inputTokens: knowledgeDiscoveries.inputTokens,
      outputTokens: knowledgeDiscoveries.outputTokens,
      createdAt: knowledgeDiscoveries.createdAt,
      startedAt: knowledgeDiscoveries.startedAt,
      finishedAt: knowledgeDiscoveries.finishedAt,
      requestedByUserId: knowledgeDiscoveries.requestedByUserId,
      requestedByName: user.name,
    })
    .from(knowledgeDiscoveries)
    .leftJoin(user, eq(user.id, knowledgeDiscoveries.requestedByUserId))
    .where(eq(knowledgeDiscoveries.dataSourceId, source.id))
    .orderBy(desc(knowledgeDiscoveries.createdAt))
    .limit(20);
  return rows.map(({ requestedByUserId, ...row }) => ({
    ...row,
    mine: requestedByUserId === actor.userId,
    progress: row.progress as Partial<DiscoveryProgress>,
  }));
}

/** Its worker sees this at its next report, and stops. What was already proposed stays. */
export async function cancelDiscovery(
  deps: DiscoveryDeps,
  actor: Actor,
  workspaceId: string,
  dataSourceId: string,
  discoveryId: string,
) {
  const source = await writable(deps.db, actor, workspaceId, dataSourceId);
  const id = parseId(discoveryId);
  const its = and(
    eq(knowledgeDiscoveries.id, id),
    eq(knowledgeDiscoveries.dataSourceId, source.id),
  );
  await changeOrganization(deps.db, actor, async (tx, current) => {
    await requireScope(tx, current, workspaceId, 'knowledge.write');
    const [cancelled] = await tx
      .update(knowledgeDiscoveries)
      .set({ status: 'cancelled', claim: null, finishedAt: sql`now()` })
      .where(and(its, inArray(knowledgeDiscoveries.status, [...OPEN])))
      .returning({ id: knowledgeDiscoveries.id });
    if (!cancelled) {
      const [ended] = await tx.select().from(knowledgeDiscoveries).where(its);
      if (!ended) throw notFound();
      return;
    }
    await recordAudit(tx, current, {
      action: 'knowledge_discovery.cancelled',
      targetType: 'knowledge_discovery',
      targetId: id,
      workspaceId: source.workspaceId,
      changedFields: ['status'],
    });
  });
}

/** `busy`: another worker holds it. */
export type DiscoveryOutcome = 'succeeded' | 'failed' | 'cancelled' | 'busy' | 'skipped';

async function claimDiscovery(db: Db, id: string, staleMs: number) {
  const claim = randomUUID();
  const [found] = await db
    .update(knowledgeDiscoveries)
    .set({
      status: 'running',
      claim,
      startedAt: sql`now()`,
      heartbeatAt: sql`now()`,
    })
    .where(
      and(
        eq(knowledgeDiscoveries.id, id),
        or(
          eq(knowledgeDiscoveries.status, 'queued'),
          and(
            eq(knowledgeDiscoveries.status, 'running'),
            lt(knowledgeDiscoveries.heartbeatAt, olderThan(staleMs)),
          ),
        ),
      ),
    )
    .returning();
  return found && { ...found, claim };
}

type Candidate = {
  rank: number;
  proposal: ProposalContent & { type: 'relationship' | 'table' | 'term' };
};

const relationships = (tables: SchemaObject[], language: DiscoveryLanguage): Candidate[] =>
  inferRelationships(tables).map(({ from, to, named, score }) => {
    const column = `${from.schema}.${from.table}.${from.columns[0]}`;
    const key = `${to.schema}.${to.table}.${to.columns[0]}`;
    const reason = FIXED[language].inferred(column, key);
    return {
      rank: score >= 3 ? 5 : 2,
      proposal: {
        type: 'relationship',
        title: `${column} → ${key}`.slice(0, 200),
        body: reason,
        details: { from, to },
        reason,
        confidence: named ? 'medium' : 'low',
      },
    };
  });

const RANK = { table: 4, term: 3, column: 1 } as const;

const described = (
  { kind, title, body, references }: Described,
  language: DiscoveryLanguage,
): Candidate => ({
  rank: RANK[kind],
  proposal: {
    type: kind === 'term' ? 'term' : 'table',
    title,
    body,
    references,
    reason: FIXED[language].described,
    confidence: 'low',
  },
});

/** Run by the worker, for the person who started it, with their access as it is now. */
export async function runDiscovery(
  deps: DiscoveryDeps,
  discoveryId: string,
): Promise<DiscoveryOutcome> {
  const { db } = deps;
  const limits = limitsOf(deps);
  const found = await claimDiscovery(db, discoveryId, limits.staleMs);
  if (!found) {
    const [other] = await db
      .select({ status: knowledgeDiscoveries.status })
      .from(knowledgeDiscoveries)
      .where(eq(knowledgeDiscoveries.id, discoveryId));
    return other?.status === 'running' ? 'busy' : 'skipped';
  }
  const { workspaceId, dataSourceId, organizationId, requestedByUserId } = found;
  const mine = and(
    eq(knowledgeDiscoveries.id, found.id),
    eq(knowledgeDiscoveries.claim, found.claim),
  );
  const language = (found.progress as Partial<DiscoveryProgress>).language ?? 'en';
  const progress: DiscoveryProgress = {
    language,
    tables: 0,
    modelCalls: 0,
    proposed: 0,
    known: 0,
    dropped: 0,
  };

  // Aborts the model call: at the time limit, or when the discovery is no longer this worker's.
  const abort = new AbortController();
  let lost = false;
  const stop = () => {
    lost = true;
    abort.abort();
  };
  /** Reports, and learns whether it was cancelled. */
  const report = async () => {
    const [held] = await db
      .update(knowledgeDiscoveries)
      .set({ progress, heartbeatAt: sql`now()` })
      .where(mine)
      .returning({ id: knowledgeDiscoveries.id });
    if (!held) stop();
    return !lost;
  };
  const heartbeat = setInterval(() => report().catch(() => {}), limits.heartbeatMs);
  const deadline = setTimeout(() => {
    progress.stoppedBy = 'time';
    abort.abort();
  }, limits.timeLimitMs);

  const finish = async (errorCode?: string, errorMessage?: string) => {
    const status = errorCode ? 'failed' : 'succeeded';
    const [held] = await db
      .update(knowledgeDiscoveries)
      .set({
        status,
        claim: null,
        progress,
        errorCode: errorCode ?? null,
        errorMessage: errorMessage ?? null,
        finishedAt: sql`now()`,
      })
      .where(mine)
      .returning({ id: knowledgeDiscoveries.id });
    return held ? status : 'cancelled';
  };

  /** The requester and the data source's allowed tables now (R3, D4). */
  const access = async () => {
    const actor = await loadActor(db, requestedByUserId, organizationId);
    const source = await writable(db, actor, workspaceId, dataSourceId);
    return { actor, allowed: await allowedObjects(db, source.id) };
  };

  try {
    let { actor, allowed } = await access();
    const tables = allowed.slice(0, limits.maxTables);
    progress.tables = tables.length;
    if (allowed.length > tables.length) progress.stoppedBy = 'tables';

    const candidates = relationships(tables, language);
    const model = tables.length > 0 ? await chosenModel(deps, actor, workspaceId) : undefined;
    let tokens = 0;
    let modelFailure: ModelError | undefined;
    for (const batch of model ? batches(tables, limits.tablesPerCall) : []) {
      if (!(await report())) return 'cancelled';
      if (abort.signal.aborted || !model) break;
      if (tokens >= limits.maxTokens) {
        progress.stoppedBy = 'tokens';
        break;
      }
      ({ actor, allowed } = await access());
      const open = new Set(allowed.map((each) => JSON.stringify([each.schema, each.name])));
      const asked = batch.filter((each) => open.has(JSON.stringify([each.schema, each.name])));
      if (asked.length === 0) continue;
      progress.modelCalls += 1;
      let text: string;
      try {
        text = await askModel(model, asked, language, abort, async (input, output) => {
          tokens += input + output;
          const used = model.used();
          await db.transaction(async (tx) => {
            await tx
              .update(knowledgeDiscoveries)
              .set({
                provider: used?.provider,
                model: used?.model,
                inputTokens: sql`${knowledgeDiscoveries.inputTokens} + ${input}`,
                outputTokens: sql`${knowledgeDiscoveries.outputTokens} + ${output}`,
              })
              .where(mine);
            // Also when it was cancelled or is gone meanwhile: the provider charges for it.
            await recordUsage(tx, {
              organizationId: found.organizationId,
              workspaceId: found.workspaceId,
              userId: found.requestedByUserId,
              kind: 'discovery',
              sourceId: found.id,
              provider: used?.provider ?? '',
              model: used?.model ?? '',
              inputTokens: input,
              outputTokens: output,
              at: found.createdAt,
            });
          });
        });
      } catch (error) {
        if (abort.signal.aborted) break;
        if (!(error instanceof ModelError)) throw error;
        modelFailure = error;
        break;
      }
      // Some libraries end the stream quietly when aborted.
      if (abort.signal.aborted) break;
      const read = readAnswer(text, asked);
      progress.dropped += read.dropped;
      candidates.push(...read.found.map((each) => described(each, language)));
    }

    candidates.sort((a, b) => b.rank - a.rank);
    const taken = await knownSubjects(db, actor, { workspaceId, dataSourceId });
    for (const { proposal } of candidates) {
      if (progress.proposed >= limits.maxProposals) break;
      if (!(await report())) return 'cancelled';
      if (abort.signal.aborted) break;
      try {
        await proposeKnowledge(
          deps,
          actor,
          workspaceId,
          { ...proposal, dataSourceId },
          { discoveryId: found.id },
          taken,
        );
        progress.proposed += 1;
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        if (error.code === 'KNOWLEDGE_KNOWN') progress.known += 1;
        // A table that was closed meanwhile, or words that may not be stored.
        else if (error.status === 422) progress.dropped += 1;
        else throw error;
      }
    }
    if (modelFailure) {
      return await finish(
        modelFailure.code,
        'The model could not be used, so no description was written.',
      );
    }
    return await finish();
  } catch (error) {
    if (error instanceof AppError && (error.status === 403 || error.status === 404)) {
      return await finish('access_lost', 'Access to this data source was lost, so it stopped.');
    }
    await finish('internal', 'Something went wrong. Start the discovery again.');
    throw error;
  } finally {
    clearInterval(heartbeat);
    clearTimeout(deadline);
  }
}
