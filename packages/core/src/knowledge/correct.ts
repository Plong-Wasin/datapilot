// What a reader finds under their answer: the definitions it rests on, the proposals the run
// made, and what the answer said, to correct a definition on the spot. Saving a correction is
// the ordinary save of a version or item: it approves only for who may approve. A right answer's
// query can be kept as an example, which is an item like any other and knows its run.
import { type Element, isElement, validateProgram } from '@datapilot/answer-ui';
import type { KnowledgeItemInput } from '@datapilot/contracts';
import { knowledgeItems, knowledgeVersions, queryExecutions, queryResults } from '@datapilot/db';
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { notFound } from '../access/errors.ts';
import type { Db } from '../access/load.ts';
import { getRun } from '../agent-runs/index.ts';
import { shareableRuns } from '../agent-runs/shareable.ts';
import type { DataDeps } from '../data-sources/index.ts';
import { AppError } from '../errors.ts';
import { createKnowledge } from './index.ts';
import { getKnowledge } from './read.ts';

const said = ({ typeName, props }: Element): string[] => {
  if (typeName === 'Text') return [String(props.text)];
  if (typeName === 'InsightCard') return [String(props.title), String(props.text)];
  return Array.isArray(props.children) ? props.children.filter(isElement).flatMap(said) : [];
};

/** The words of an answer, without its numbers: those live in results. */
function statementOf(program: string | null) {
  const checked = program ? validateProgram(program) : undefined;
  return checked?.ok ? said(checked.root).join('\n') : '';
}

const TITLE_WORDS = 80;

/** The results an answer cites, in its order, each with what the answer calls it. */
function citationsOf(element: Element, found = new Map<string, string | null>()) {
  const { typeName, props } = element;
  const { resultId, baseResultId, resultIds, children } = props;
  const name = [props.title, props.label, typeName === 'InsightCard' ? props.text : null].find(
    (each) => typeof each === 'string',
  ) as string | undefined;
  for (const id of [resultId, baseResultId, ...(Array.isArray(resultIds) ? resultIds : [])]) {
    if (typeof id === 'string') found.set(id, found.get(id) ?? name?.slice(0, TITLE_WORDS) ?? null);
  }
  if (Array.isArray(children)) {
    for (const child of children.filter(isElement)) citationsOf(child, found);
  }
  return found;
}

/**
 * The queries of this run that can be kept as an example: cited by the answer, succeeded, and
 * about nothing that is closed, gone or repointed since. A result that expired names no query.
 */
async function offeredQueries(
  db: Db,
  workspaceId: string,
  run: Awaited<ReturnType<typeof getRun>>,
) {
  const checked = run.answer ? validateProgram(run.answer) : undefined;
  if (!checked?.ok || run.queryExecutionIds.length === 0) return [];
  const cited = citationsOf(checked.root);
  if (cited.size === 0) return [];
  const rows = await db
    .select({
      resultId: queryResults.id,
      executionId: queryExecutions.id,
      dataSourceId: queryExecutions.dataSourceId,
      sql: queryExecutions.sql,
      tables: queryExecutions.tables,
      createdAt: queryExecutions.createdAt,
    })
    .from(queryExecutions)
    .innerJoin(queryResults, eq(queryResults.executionId, queryExecutions.id))
    .where(
      and(
        inArray(queryExecutions.id, run.queryExecutionIds),
        eq(queryExecutions.workspaceId, workspaceId),
        eq(queryExecutions.outcome, 'succeeded'),
      ),
    );
  const subject = ({ executionId, createdAt }: (typeof rows)[number]) => ({
    queryExecutionIds: [executionId],
    rowExecutionIds: [],
    seenTables: [],
    createdAt,
  });
  const readable = await shareableRuns(db, rows.map(subject));
  const byResult = new Map(rows.map((row) => [row.resultId, row]));
  return [...cited].flatMap(([resultId, title]) => {
    const row = byResult.get(resultId);
    if (!row || !readable(subject(row))) return [];
    const { executionId, dataSourceId, sql, tables } = row;
    return [
      {
        executionId,
        dataSourceId,
        sql,
        tables: tables.map(({ schema, name }) => ({ dataSourceId, schema, table: name })),
        title,
      },
    ];
  });
}

/**
 * Keeps one of the queries a right answer offers as a `query` item of its data source, written by
 * the member, with the run as evidence.
 */
export async function keepExample(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string,
  runId: string,
  input: KnowledgeItemInput,
) {
  const run = await getRun(deps.db, actor, workspaceId, runId);
  const [executionId, more] = input.evidence?.queryExecutionIds ?? [];
  const query = (await offeredQueries(deps.db, workspaceId, run)).find(
    (each) => each.executionId === executionId,
  );
  if (!query || more || input.type !== 'query' || input.dataSourceId !== query.dataSourceId) {
    throw notFound();
  }
  return createKnowledge(deps, actor, workspaceId, input, { agentRunId: run.id });
}

export async function getAnswerKnowledge(db: Db, actor: Actor, workspaceId: string, runId: string) {
  // The author of the conversation only, while they may query; else 404 or 403.
  const run = await getRun(db, actor, workspaceId, runId);
  const rows = await db
    .select({
      versionId: knowledgeVersions.id,
      agentRunId: knowledgeVersions.agentRunId,
      origin: knowledgeVersions.origin,
      status: knowledgeVersions.status,
      itemId: knowledgeItems.id,
      workspaceId: knowledgeItems.workspaceId,
    })
    .from(knowledgeVersions)
    .innerJoin(knowledgeItems, eq(knowledgeItems.id, knowledgeVersions.itemId))
    .where(
      and(
        eq(knowledgeItems.organizationId, actor.organizationId),
        or(
          inArray(knowledgeVersions.id, run.knowledgeVersionIds),
          eq(knowledgeVersions.agentRunId, run.id),
        ),
      ),
    )
    .orderBy(asc(knowledgeVersions.createdAt));

  /** The item and this version of it as the actor may see them now, if they may. */
  async function open({ itemId, versionId, workspaceId: at }: (typeof rows)[number]) {
    const item = await getKnowledge(db, actor, at ?? undefined, itemId).catch((error) => {
      if (error instanceof AppError && error.status === 404) return undefined;
      throw error;
    });
    const version = item?.versions.find((each) => each.id === versionId);
    return item && version && !version.hidden ? { item, version } : undefined;
  }

  const byVersion = new Map(rows.map((row) => [row.versionId, row]));
  const used = [];
  for (const id of run.knowledgeVersionIds) {
    const row = byVersion.get(id);
    const found = row && (await open(row));
    if (!found) continue;
    const { item, version } = found;
    const deprecated = item.state === 'deprecated';
    used.push({
      itemId: item.id,
      versionId: id,
      type: item.type,
      title: version.title,
      workspaceId: item.workspaceId,
      dataSourceId: item.dataSourceId,
      approvedByName: version.reviewerName,
      approvedAt: version.reviewedAt,
      deprecated,
      notUsed: deprecated ? null : item.notUsed,
      changed: deprecated || item.approvedVersionId !== id,
    });
  }

  const proposals = [];
  for (const row of rows.filter((each) => each.agentRunId === run.id && each.origin === 'ai')) {
    const found = await open(row);
    if (!found) continue;
    proposals.push({
      itemId: found.item.id,
      versionId: found.version.id,
      title: found.version.title,
      status: found.version.status,
      reviewNote: found.version.reviewNote,
    });
  }

  // Rows are oldest first: the newest of a kept example says what became of it.
  const kept = rows.findLast((each) => each.agentRunId === run.id && each.origin === 'person');

  return {
    queries: await offeredQueries(db, workspaceId, run),
    example: kept ? { itemId: kept.itemId, status: kept.status } : null,
    used,
    // Used, and closed to the reader since: said to exist, never named.
    unseen: run.knowledgeVersionIds.length - used.length,
    proposals,
    statement: statementOf(run.answer),
  };
}
