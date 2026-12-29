import { randomUUID } from 'node:crypto';
import { guard, type ResultColumn, type TableName, type Value } from '@datapilot/connectors';
import { allowedTables, dataSources, queryExecutions, queryResults } from '@datapilot/db';
import { and, desc, eq, gt, isNull, lt, lte, sql } from 'drizzle-orm';
import { type Actor, can } from '../access/access.ts';
import { forbidden, notFound, parseId } from '../access/errors.ts';
import { type Db, requireWorkspace } from '../access/load.ts';
import {
  allowedObjects,
  cleanError,
  type DataDeps,
  DIALECTS,
  openConnector,
  ownerColumns,
  requireDataSource,
} from '../data-sources/index.ts';
import { acquireSlot } from './slots.ts';

export * from './slots.ts';

export type ExecutionReport = {
  executionId: string;
  outcome: 'succeeded' | 'failed' | 'refused';
  durationMs: number;
  /** Set when it succeeded. */
  resultId: string | null;
  rowCount: number | null;
  truncated: boolean;
  /** Set when it failed or was refused. The code is stable; the UI translates by it. */
  error: { code: string; message: string } | null;
};

/** Connector failures that are DataPilot saying no, not the database failing. */
const REFUSALS = new Set(['write_capable', 'address_refused']);

const REPOINTED = {
  code: 'repointed',
  message: 'The data source was pointed to another database while the query ran. Run it again.',
};

const BUSY = {
  code: 'busy',
  message: 'Too many queries are running on this data source. Try again shortly.',
};

/** Longest SQL kept in a record; the guard refuses anything longer. */
const MAX_RECORDED_SQL = 100_000;

/**
 * The only way a statement reaches a customer database: access, guard, connector, stored
 * result, record. The text that is checked is the text that runs (Q6).
 */
export async function executeQuery(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string,
  dataSourceId: string,
  statement: string,
  options: {
    signal?: AbortSignal;
    /** Called once the execution is on record, before anything else can fail. */
    recorded?: (executionId: string) => Promise<void>;
  } = {},
): Promise<ExecutionReport> {
  const { db, limits } = deps;
  const workspace = await requireWorkspace(db, actor, workspaceId);
  const [source] = await db
    .select()
    .from(dataSources)
    .where(
      and(
        eq(dataSources.id, parseId(dataSourceId)),
        eq(dataSources.organizationId, actor.organizationId),
        eq(dataSources.workspaceId, workspace.id),
        isNull(dataSources.deletedAt),
      ),
    );
  if (!source) throw notFound();

  const started = performance.now();
  const executionId = randomUUID();
  await db.insert(queryExecutions).values({
    id: executionId,
    ...ownerColumns(source),
    actorUserId: actor.userId,
    sql: statement.slice(0, MAX_RECORDED_SQL).replaceAll('\0', '').toWellFormed(),
  });
  await options.recorded?.(executionId);

  let tables: TableName[] = [];
  const finish = async (
    outcome: ExecutionReport['outcome'],
    rest: Partial<Pick<ExecutionReport, 'error' | 'resultId' | 'rowCount' | 'truncated'>>,
  ): Promise<ExecutionReport> => {
    const report = {
      executionId,
      outcome,
      durationMs: Math.round(performance.now() - started),
      resultId: null,
      rowCount: null,
      truncated: false,
      error: null,
      ...rest,
    };
    await db
      .update(queryExecutions)
      .set({
        outcome,
        tables,
        durationMs: report.durationMs,
        rowCount: report.rowCount,
        truncated: report.truncated,
        errorCode: report.error?.code,
        errorMessage: report.error?.message.replaceAll('\0', '').toWellFormed(),
      })
      .where(eq(queryExecutions.id, executionId));
    return report;
  };

  if (
    !can(actor, 'query.run', { organizationId: actor.organizationId, workspaceId: workspace.id })
  ) {
    const error = forbidden();
    await finish('refused', { error: { code: error.code, message: error.message } });
    throw error;
  }

  let release: (() => Promise<void>) | undefined;
  let connector: Awaited<ReturnType<typeof openConnector>> | undefined;
  try {
    const allowed = await allowedObjects(db, source.id);
    const verdict = await guard(statement, {
      dialect: DIALECTS[source.type],
      parser: deps.parser,
      tables: allowed.map(({ schema, name, columns }) => ({
        schema,
        name,
        columns: columns.map((column) => column.name),
      })),
    });
    if (!verdict.ok) {
      const { code, message } = verdict;
      return await finish('refused', { error: { code, message } });
    }
    tables = verdict.tables;

    release = await acquireSlot(deps, source);
    if (!release) return await finish('refused', { error: BUSY });
    connector = await openConnector(deps, source);
    const result = await connector.runQuery(statement, {
      signal: options.signal,
      timeoutMs: limits.queryTimeoutMs,
      maxRows: limits.maxRows,
      maxBytes: limits.maxBytes,
    });

    await db.delete(queryResults).where(lte(queryResults.expiresAt, sql`now()`));
    const resultId = randomUUID();
    // Rows of a database the data source no longer points to are not kept. The row lock makes
    // a change of its address wait, and then delete what was stored here.
    const kept = await db.transaction(async (tx) => {
      const [now] = await tx
        .select({ repointedAt: dataSources.repointedAt })
        .from(dataSources)
        .where(and(eq(dataSources.id, source.id), isNull(dataSources.deletedAt)))
        .for('share');
      if (!now || now.repointedAt?.getTime() !== source.repointedAt?.getTime()) return false;
      await tx.insert(queryResults).values({
        id: resultId,
        ...ownerColumns(source),
        executionId,
        actorUserId: actor.userId,
        tables,
        columns: JSON.stringify(result.columns),
        rows: JSON.stringify(result.rows),
        truncated: result.truncated,
        expiresAt: sql`now() + ${limits.resultTtlMs} * interval '1 millisecond'`,
      });
      return true;
    });
    if (!kept) return await finish('failed', { error: REPOINTED });
    return await finish('succeeded', {
      resultId,
      rowCount: result.rows.length,
      truncated: result.truncated,
    });
  } catch (cause) {
    const error = cleanError(cause);
    const report = await finish(REFUSALS.has(error.code) ? 'refused' : 'failed', { error });
    if (error.code === 'internal') throw cause;
    return report;
  } finally {
    await connector?.close();
    await release?.();
  }
}

const key = ({ schema, name }: TableName) => JSON.stringify([schema, name]);

/**
 * A page of a stored result: only for the actor who ran it, while they may still query the data
 * source and every table it read is still allowed (Q9).
 */
export async function readResult(
  db: Db,
  actor: Actor,
  workspaceId: string,
  resultId: string,
  page: { offset: number; limit: number },
) {
  const workspace = await requireWorkspace(db, actor, workspaceId, 'query.run');
  const [found] = await db
    .select({ result: queryResults, sql: queryExecutions.sql })
    .from(queryResults)
    .innerJoin(queryExecutions, eq(queryExecutions.id, queryResults.executionId))
    .where(
      and(
        eq(queryResults.id, parseId(resultId)),
        eq(queryResults.organizationId, actor.organizationId),
        eq(queryResults.workspaceId, workspace.id),
        eq(queryResults.actorUserId, actor.userId),
        gt(queryResults.expiresAt, sql`now()`),
      ),
    );
  if (!found) throw notFound();
  const { result } = found;
  // Also for a result that read no table: a deleted data source takes its results with it.
  await requireDataSource(db, actor, workspaceId, result.dataSourceId, 'query.run');
  const allowed = await db
    .select()
    .from(allowedTables)
    .where(eq(allowedTables.dataSourceId, result.dataSourceId));
  const names = new Set(allowed.map(key));
  if (!result.tables.every((table) => names.has(key(table)))) throw notFound();
  const rows = JSON.parse(result.rows) as Value[][];
  return {
    resultId: result.id,
    dataSourceId: result.dataSourceId,
    columns: JSON.parse(result.columns) as ResultColumn[],
    rows: rows.slice(page.offset, page.offset + page.limit),
    offset: page.offset,
    totalRows: rows.length,
    truncated: result.truncated,
    expiresAt: result.expiresAt,
    /** Shown under the same check as the rows (Q8). */
    sql: found.sql,
  };
}

/** Spare time after the longest a query may wait and run, before its process is taken for dead. */
const ABANDONED_MARGIN_MS = 60_000;

/** Closes executions whose process died, so that none reads as running for ever (Q8). */
async function closeAbandoned({ db, limits }: Pick<DataDeps, 'db' | 'limits'>, sourceId: string) {
  const longest = limits.slotWaitMs + limits.queryTimeoutMs + ABANDONED_MARGIN_MS;
  await db
    .update(queryExecutions)
    .set({
      outcome: 'failed',
      errorCode: 'abandoned',
      errorMessage: 'The query stopped before it finished. Run it again.',
    })
    .where(
      and(
        eq(queryExecutions.dataSourceId, sourceId),
        eq(queryExecutions.outcome, 'running'),
        lt(queryExecutions.createdAt, sql`now() - ${longest} * interval '1 millisecond'`),
      ),
    );
}

/** Newest first. SQL text is shown only to people who may query the data source (Q8). */
export async function listExecutions(
  deps: Pick<DataDeps, 'db' | 'limits'>,
  actor: Actor,
  workspaceId: string,
  dataSourceId: string,
) {
  const { db } = deps;
  const source = await requireDataSource(db, actor, workspaceId, dataSourceId, 'query.run');
  await closeAbandoned(deps, source.id);
  return db
    .select({
      id: queryExecutions.id,
      actorUserId: queryExecutions.actorUserId,
      sql: queryExecutions.sql,
      tables: queryExecutions.tables,
      outcome: queryExecutions.outcome,
      errorCode: queryExecutions.errorCode,
      errorMessage: queryExecutions.errorMessage,
      durationMs: queryExecutions.durationMs,
      rowCount: queryExecutions.rowCount,
      truncated: queryExecutions.truncated,
      createdAt: queryExecutions.createdAt,
    })
    .from(queryExecutions)
    .where(eq(queryExecutions.dataSourceId, source.id))
    .orderBy(desc(queryExecutions.createdAt))
    .limit(100);
}
