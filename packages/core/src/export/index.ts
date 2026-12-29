// CSV of a query result or of a report's result, for whoever may read it now, audited (D-5).
import { reportResults } from '@datapilot/db';
import { and, eq } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { notFound, parseId } from '../access/errors.ts';
import type { Db } from '../access/load.ts';
import { recordAudit } from '../audit/index.ts';
import { readResult } from '../query-execution/index.ts';
import { hiddenReports, requireReport, resultTables } from '../reports/index.ts';
import { type CsvFile, csvFile } from './csv.ts';

export * from './csv.ts';

async function audited(
  db: Db,
  actor: Actor,
  change: Parameters<typeof recordAudit>[2],
  file: CsvFile,
) {
  await db.transaction((tx) => recordAudit(tx, actor, change));
  return file;
}

export async function exportQueryResult(
  db: Db,
  actor: Actor,
  workspaceId: string,
  resultId: string,
) {
  const result = await readResult(db, actor, workspaceId, resultId, {
    offset: 0,
    limit: Number.MAX_SAFE_INTEGER,
  });
  return audited(
    db,
    actor,
    {
      action: 'query_result.exported',
      targetType: 'query_result',
      targetId: result.resultId,
      workspaceId: parseId(workspaceId),
    },
    csvFile({ name: `result-${result.resultId.slice(0, 8)}`, ...result }),
  );
}

export async function exportReportResult(
  db: Db,
  actor: Actor,
  workspaceId: string,
  reportId: string,
  resultId: string,
) {
  const report = await requireReport(db, actor, workspaceId, reportId);
  const results = await resultTables(db, [report.id]);
  const id = parseId(resultId);
  const at = results.findIndex((each) => each.resultId === id);
  const [result] = await db
    .select()
    .from(reportResults)
    .where(and(eq(reportResults.reportId, report.id), eq(reportResults.resultId, id)));
  // Hidden rows answer as missing ones do (D-2).
  if (!result || (await hiddenReports(db, [report], results)).has(report.id)) throw notFound();
  return audited(
    db,
    actor,
    {
      action: 'report.exported',
      targetType: 'report',
      targetId: report.id,
      workspaceId: report.workspaceId,
    },
    csvFile({
      name: results.length > 1 ? `${report.title} ${at + 1}` : report.title,
      columns: JSON.parse(result.columns),
      rows: JSON.parse(result.rows),
      truncated: result.truncated,
    }),
  );
}
