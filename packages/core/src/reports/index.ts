// Reports: an answer a member saved for the workspace, with its own copy of the rows.
import { citedResultIds, validateProgram } from '@datapilot/answer-ui';
import type { ResultColumn, Value } from '@datapilot/connectors';
import type { ReportHidden } from '@datapilot/contracts';
import {
  agentRuns,
  allowedTables,
  dataSources,
  knowledgeVersions,
  queryExecutions,
  queryResults,
  reportResults,
  reports,
  type SeenTable,
  user,
} from '@datapilot/db';
import { and, asc, desc, eq, gte, inArray } from 'drizzle-orm';
import { type Actor, can } from '../access/access.ts';
import { forbidden, notFound, parseId } from '../access/errors.ts';
import { changeOrganization, type Db, type Executor, requireWorkspace } from '../access/load.ts';
import { distinctTables } from '../agent-runs/shareable.ts';
import { cleanText } from '../agent-runs/store.ts';
import { recordAudit } from '../audit/index.ts';
import type { DataDeps } from '../data-sources/index.ts';
import { AppError } from '../errors.ts';
import type { Reference } from '../knowledge/content.ts';
import { executeQuery, readResult } from '../query-execution/index.ts';

type Report = typeof reports.$inferSelect;
type StoredResult = typeof reportResults.$inferSelect;

/** What a report keeps of a result: everything a refresh replaces. */
type Copy = Pick<StoredResult, 'tables' | 'columns' | 'rows' | 'truncated' | 'ranAt'>;

const unreadable = () =>
  new AppError(
    409,
    'RESULTS_UNREADABLE',
    'The results of this answer can no longer be read. Ask the question again.',
  );

const isAdmin = (actor: Actor, workspaceId: string) =>
  actor.organizationRole === 'owner' || actor.workspaceRoles.get(workspaceId) === 'admin';

/** Rename, refresh and delete: the author and workspace admins (D-4). */
function mayManage(actor: Actor, report: Report): boolean {
  const resource = { organizationId: report.organizationId, workspaceId: report.workspaceId };
  return (
    can(actor, 'report.write', resource) &&
    (report.authorUserId === actor.userId || isAdmin(actor, report.workspaceId))
  );
}

/** The report, when it is in this workspace and the actor may read it. Else 404 or 403. */
export async function requireReport(
  db: Executor,
  actor: Actor,
  workspaceId: string,
  reportId: string,
): Promise<Report> {
  const workspace = await requireWorkspace(db, actor, workspaceId, 'report.view');
  const [report] = await db
    .select()
    .from(reports)
    .where(
      and(
        eq(reports.id, parseId(reportId)),
        eq(reports.organizationId, actor.organizationId),
        eq(reports.workspaceId, workspace.id),
      ),
    );
  if (!report) throw notFound();
  return report;
}

/** Results without their rows, which can be large: enough to say which reports are hidden. */
export const resultTables = (db: Executor, reportIds: string[]) =>
  reportIds.length === 0
    ? Promise.resolve([])
    : db
        .select({
          reportId: reportResults.reportId,
          resultId: reportResults.resultId,
          dataSourceId: reportResults.dataSourceId,
          tables: reportResults.tables,
          ranAt: reportResults.ranAt,
        })
        .from(reportResults)
        .where(inArray(reportResults.reportId, reportIds))
        .orderBy(asc(reportResults.position));

export const storedResults = (db: Executor, reportIds: string[]) =>
  reportIds.length === 0
    ? Promise.resolve([])
    : db
        .select()
        .from(reportResults)
        .where(inArray(reportResults.reportId, reportIds))
        .orderBy(asc(reportResults.position));

const key = (dataSourceId: string, { schema, name }: { schema: string; name: string }) =>
  JSON.stringify([dataSourceId, schema, name]);

/**
 * Why each report's rows and words are hidden, for everyone, when they are: a data source it read
 * is gone or points to another database since, or a table it read is not allowed now (D-2). That counts the tables of its results and
 * those its words may speak of. Reports that may be shown are not in the map.
 */
export async function hiddenReports(
  db: Executor,
  found: Pick<Report, 'id' | 'readTables' | 'createdAt'>[],
  results: Pick<StoredResult, 'reportId' | 'dataSourceId' | 'tables'>[],
): Promise<Map<string, ReportHidden>> {
  const reads = [
    ...results.flatMap(({ reportId, dataSourceId, tables }) => [
      // A result that read no table still goes with its data source.
      { reportId, dataSourceId, table: undefined },
      ...tables.map((table) => ({ reportId, dataSourceId, table })),
    ]),
    ...found.flatMap((report) =>
      report.readTables.map((table) => ({
        reportId: report.id,
        dataSourceId: table.dataSourceId,
        table,
      })),
    ),
  ];
  const sources = [...new Set(reads.map((each) => each.dataSourceId))];
  if (sources.length === 0) return new Map();
  const stored = await db.select().from(dataSources).where(inArray(dataSources.id, sources));
  const present = new Map(
    stored.filter((each) => !each.deletedAt).map((each) => [each.id, each.repointedAt]),
  );
  const savedAt = new Map(found.map((report) => [report.id, report.createdAt]));
  const allowed = new Set(
    (await db.select().from(allowedTables).where(inArray(allowedTables.dataSourceId, sources))).map(
      (table) => key(table.dataSourceId, table),
    ),
  );
  const hidden = new Map<string, ReportHidden>();
  for (const { reportId, dataSourceId, table } of reads) {
    const repointedAt = present.get(dataSourceId);
    if (repointedAt === undefined) hidden.set(reportId, 'data_source_removed');
    else if (repointedAt && (savedAt.get(reportId) ?? 0) <= repointedAt) {
      if (!hidden.has(reportId)) hidden.set(reportId, 'data_source_changed');
    } else if (table && !allowed.has(key(dataSourceId, table)) && !hidden.has(reportId)) {
      hidden.set(reportId, 'table_not_allowed');
    }
  }
  return hidden;
}

/**
 * The tables of every execution whose rows the run's model could read, in this exchange or an
 * earlier one, and of the run's own queries. A refused query read nothing. Tables the model was
 * only shown the names of do not count.
 */
async function tablesRead(db: Db, run: typeof agentRuns.$inferSelect): Promise<SeenTable[]> {
  const ids = [...new Set([...run.queryExecutionIds, ...run.rowExecutionIds])];
  if (ids.length === 0) return [];
  const executions = await db
    .select({
      dataSourceId: queryExecutions.dataSourceId,
      tables: queryExecutions.tables,
      outcome: queryExecutions.outcome,
    })
    .from(queryExecutions)
    .where(and(inArray(queryExecutions.id, ids), eq(queryExecutions.workspaceId, run.workspaceId)));
  // Without its record, what a query read cannot be told.
  if (executions.length < ids.length) throw unreadable();
  return distinctTables(
    executions
      .filter((each) => each.outcome !== 'refused')
      .flatMap(({ dataSourceId, tables }) =>
        tables.map(({ schema, name }) => ({ dataSourceId, schema, name })),
      ),
  );
}

/** The tables that the definitions the run used speak of: its words may repeat them (D-2). */
async function definitionTables(
  db: Db,
  { knowledgeVersionIds, organizationId }: typeof agentRuns.$inferSelect,
): Promise<SeenTable[]> {
  if (knowledgeVersionIds.length === 0) return [];
  const versions = await db
    .select({ references: knowledgeVersions.references })
    .from(knowledgeVersions)
    .where(
      and(
        inArray(knowledgeVersions.id, knowledgeVersionIds),
        eq(knowledgeVersions.organizationId, organizationId),
      ),
    );
  // Without its record, what a definition speaks of cannot be told.
  if (versions.length < new Set(knowledgeVersionIds).size) throw unreadable();
  return versions.flatMap(({ references }) =>
    (references as Reference[]).map(({ dataSourceId, schema, table }) => ({
      dataSourceId,
      schema,
      name: table,
    })),
  );
}

async function names(db: Executor, userIds: (string | null)[]) {
  const wanted = [...new Set(userIds.filter((id) => id !== null))];
  const found = await db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(inArray(user.id, wanted));
  const byId = new Map(found.map((each) => [each.id, each.name]));
  return (id: string | null) => (id === null ? null : (byId.get(id) ?? null));
}

/** When the data shown was read: the oldest of the results. */
function dataAt(results: Pick<StoredResult, 'ranAt'>[]): Date | null {
  const times = results.map((each) => each.ranAt.getTime());
  return times.length === 0 ? null : new Date(Math.min(...times));
}

/** Newest first. No rows: those are read one report at a time. */
export async function listReports(db: Db, actor: Actor, workspaceId: string) {
  const workspace = await requireWorkspace(db, actor, workspaceId, 'report.view');
  const found = await db
    .select()
    .from(reports)
    .where(
      and(eq(reports.organizationId, actor.organizationId), eq(reports.workspaceId, workspace.id)),
    )
    .orderBy(desc(reports.createdAt))
    .limit(200);
  if (found.length === 0) return [];
  const results = await resultTables(
    db,
    found.map((report) => report.id),
  );
  const hidden = await hiddenReports(db, found, results);
  const name = await names(
    db,
    found.map((report) => report.authorUserId),
  );
  return found.map((report) => ({
    id: report.id,
    title: report.title,
    authorName: name(report.authorUserId),
    createdAt: report.createdAt,
    refreshedAt: report.refreshedAt,
    dataAt: hidden.has(report.id)
      ? null
      : dataAt(results.filter((each) => each.reportId === report.id)),
    timeZone: workspace.timeZone,
    hidden: hidden.get(report.id) ?? null,
  }));
}

export async function getReport(db: Db, actor: Actor, workspaceId: string, reportId: string) {
  const report = await requireReport(db, actor, workspaceId, reportId);
  const workspace = await requireWorkspace(db, actor, workspaceId);
  const results = await storedResults(db, [report.id]);
  const hidden = (await hiddenReports(db, [report], results)).get(report.id) ?? null;
  const name = await names(db, [report.authorUserId, report.refreshedByUserId]);
  const resource = { organizationId: actor.organizationId, workspaceId: workspace.id };
  // SQL is shown only to people who may query (Q8).
  const querying = can(actor, 'query.run', resource);
  const sources = await db
    .select({ id: dataSources.id, name: dataSources.name, sample: dataSources.sample })
    .from(dataSources)
    .where(
      inArray(
        dataSources.id,
        results.map((each) => each.dataSourceId),
      ),
    );
  const manage = mayManage(actor, report);
  return {
    id: report.id,
    title: report.title,
    authorName: name(report.authorUserId),
    createdAt: report.createdAt,
    refreshedAt: report.refreshedAt,
    refreshedByName: name(report.refreshedByUserId),
    dataAt: hidden ? null : dataAt(results),
    timeZone: workspace.timeZone,
    /** As the answer was counted: a later change of the workspace's zone moves no row. */
    countedIn: report.timeZone,
    canManage: manage,
    canRefresh: manage && querying && !hidden,
    hidden,
    sources,
    // The program's words may repeat what the rows say: it is hidden with them.
    program: hidden ? null : report.program,
    results: hidden
      ? []
      : results.map((result) => ({
          resultId: result.resultId,
          columns: JSON.parse(result.columns) as ResultColumn[],
          rows: JSON.parse(result.rows) as Value[][],
          truncated: result.truncated,
          sql: querying ? result.sql : null,
        })),
  };
}

/**
 * Saves an answer of the actor's own as a report (D-1). Each result it cites is read as its
 * reader would read it now, then copied.
 */
export async function saveReport(
  db: Db,
  actor: Actor,
  workspaceId: string,
  input: { runId: string; title: string },
) {
  const workspace = await requireWorkspace(db, actor, workspaceId, 'report.write');
  const [run] = await db
    .select()
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.id, parseId(input.runId)),
        eq(agentRuns.organizationId, actor.organizationId),
        eq(agentRuns.workspaceId, workspace.id),
        eq(agentRuns.authorUserId, actor.userId),
      ),
    );
  if (!run) throw notFound();
  const checked = run.status === 'completed' && run.answer ? validateProgram(run.answer) : null;
  const cited = checked?.ok ? citedResultIds(checked.root) : [];
  if (!run.answer || cited.length === 0) {
    throw new AppError(422, 'NOTHING_TO_SAVE', 'This answer shows no result that can be saved.');
  }
  const copies: (Copy & Pick<StoredResult, 'resultId' | 'dataSourceId' | 'sql'>)[] = [];
  for (const resultId of cited) {
    const copy = await copyResult(db, actor, workspace.id, resultId);
    if (!copy) throw unreadable();
    copies.push({ resultId, ...copy });
  }
  const { answer: program, timeZone } = run;
  const readTables = distinctTables([
    ...(await tablesRead(db, run)),
    ...(await definitionTables(db, run)),
  ]);
  const sources = [...copies, ...readTables].map((each) => each.dataSourceId);
  return changeOrganization(db, actor, async (tx, current) => {
    await requireWorkspace(tx, current, workspace.id, 'report.write');
    const [moved] = await tx
      .select({ id: dataSources.id })
      .from(dataSources)
      .where(and(inArray(dataSources.id, sources), gte(dataSources.repointedAt, run.createdAt)))
      .limit(1);
    // Its rows are of a database that this data source no longer points to.
    if (moved) throw unreadable();
    const [report] = await tx
      .insert(reports)
      .values({
        organizationId: current.organizationId,
        workspaceId: workspace.id,
        authorUserId: current.userId,
        title: cleanText(input.title),
        program,
        readTables,
        timeZone,
      })
      .returning();
    if (!report) throw new Error('report not inserted');
    await tx.insert(reportResults).values(
      copies.map((copy, position) => ({
        ...copy,
        position,
        reportId: report.id,
        organizationId: report.organizationId,
        workspaceId: report.workspaceId,
      })),
    );
    await recordAudit(tx, current, {
      action: 'report.created',
      targetType: 'report',
      targetId: report.id,
      workspaceId: report.workspaceId,
    });
    return { id: report.id, title: report.title };
  });
}

/** A stored result of the actor's, while they may still read it (Q9). */
async function copyResult(db: Db, actor: Actor, workspaceId: string, resultId: string) {
  try {
    const read = await readResult(db, actor, workspaceId, resultId, { offset: 0, limit: 0 });
    const [stored] = await db.select().from(queryResults).where(eq(queryResults.id, read.resultId));
    if (!stored) return undefined;
    const { dataSourceId, tables, columns, rows, truncated, createdAt: ranAt } = stored;
    return { dataSourceId, sql: read.sql, tables, columns, rows, truncated, ranAt };
  } catch (error) {
    if (error instanceof AppError && error.status === 404) return undefined;
    throw error;
  }
}

/** A change to a report by someone who may make it, behind the organization's lock. */
function changeReport<T>(
  db: Db,
  actor: Actor,
  workspaceId: string,
  reportId: string,
  action: string,
  change: (tx: Executor, report: Report, current: Actor) => Promise<T>,
) {
  return changeOrganization(db, actor, async (tx, current) => {
    const report = await requireReport(tx, current, workspaceId, reportId);
    if (!mayManage(current, report)) throw forbidden();
    const done = await change(tx, report, current);
    await recordAudit(tx, current, {
      action,
      targetType: 'report',
      targetId: report.id,
      workspaceId: report.workspaceId,
    });
    return done;
  });
}

export function renameReport(
  db: Db,
  actor: Actor,
  workspaceId: string,
  reportId: string,
  title: string,
) {
  return changeReport(db, actor, workspaceId, reportId, 'report.renamed', async (tx, report) => {
    const renamed = cleanText(title);
    await tx.update(reports).set({ title: renamed }).where(eq(reports.id, report.id));
    return { id: report.id, title: renamed };
  });
}

export function deleteReport(db: Db, actor: Actor, workspaceId: string, reportId: string) {
  return changeReport(db, actor, workspaceId, reportId, 'report.deleted', async (tx, report) => {
    await tx.delete(reports).where(eq(reports.id, report.id));
  });
}

/**
 * Runs the report's SQL again as the person who asked, guard and record included. Every result
 * is replaced together, or none (D-3).
 */
export async function refreshReport(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string,
  reportId: string,
  options: { signal?: AbortSignal } = {},
) {
  const { db } = deps;
  const report = await requireReport(db, actor, workspaceId, reportId);
  if (!mayManage(actor, report)) throw forbidden();
  const results = await storedResults(db, [report.id]);
  if ((await hiddenReports(db, [report], results)).has(report.id)) {
    throw new AppError(
      409,
      'REPORT_HIDDEN',
      'This report reads data that is no longer open, so it cannot be refreshed.',
    );
  }
  const fresh: { resultId: string; copy: Copy }[] = [];
  for (const result of results) {
    const done = await executeQuery(
      deps,
      actor,
      report.workspaceId,
      result.dataSourceId,
      result.sql,
      options,
    );
    const copy = done.resultId
      ? await copyResult(db, actor, report.workspaceId, done.resultId)
      : undefined;
    if (!copy) {
      const reason = done.error?.message ?? 'The new rows could not be read.';
      throw new AppError(422, 'REFRESH_FAILED', `Nothing was changed. ${reason}`);
    }
    const { tables, columns, rows, truncated, ranAt } = copy;
    fresh.push({ resultId: result.resultId, copy: { tables, columns, rows, truncated, ranAt } });
  }
  return changeReport(db, actor, workspaceId, reportId, 'report.refreshed', async (tx, current) => {
    // The slower of two refreshes may hold the older rows.
    if (current.refreshedAt?.getTime() !== report.refreshedAt?.getTime()) {
      throw new AppError(409, 'REPORT_MOVED', 'Someone else refreshed this report just now.');
    }
    for (const { resultId, copy } of fresh) {
      await tx
        .update(reportResults)
        .set(copy)
        .where(and(eq(reportResults.reportId, current.id), eq(reportResults.resultId, resultId)));
    }
    await tx
      .update(reports)
      .set({ refreshedAt: new Date(), refreshedByUserId: actor.userId })
      .where(eq(reports.id, current.id));
    return { id: current.id };
  });
}
