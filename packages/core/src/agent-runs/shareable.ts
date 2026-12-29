import { allowedTables, dataSources, queryExecutions } from '@datapilot/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Db } from '../access/load.ts';

const key = ({ schema, name }: { schema: string; name: string }) => JSON.stringify([schema, name]);

/**
 * Of these executions, those whose data source still exists and whose tables are all still
 * allowed, and whether their rows may go to a model now.
 */
export async function shareableExecutions(
  db: Db,
  ids: string[],
): Promise<Map<string, { rows: boolean }>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  const executions = await db
    .select({
      id: queryExecutions.id,
      tables: queryExecutions.tables,
      dataSourceId: dataSources.id,
      modelSharing: dataSources.modelSharing,
    })
    .from(queryExecutions)
    .innerJoin(dataSources, eq(dataSources.id, queryExecutions.dataSourceId))
    .where(and(inArray(queryExecutions.id, wanted), isNull(dataSources.deletedAt)));
  const sources = [...new Set(executions.map((each) => each.dataSourceId))];
  const allowed = new Set(
    sources.length === 0
      ? []
      : (
          await db.select().from(allowedTables).where(inArray(allowedTables.dataSourceId, sources))
        ).map((table) => table.dataSourceId + key(table)),
  );
  return new Map(
    executions
      .filter((each) => each.tables.every((table) => allowed.has(each.dataSourceId + key(table))))
      .map((each) => [each.id, { rows: each.modelSharing === 'schema_and_results' }]),
  );
}
