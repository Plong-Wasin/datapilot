import { allowedTables, dataSources, queryExecutions, type SeenTable } from '@datapilot/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Db } from '../access/load.ts';

const key = (table: SeenTable) => JSON.stringify([table.dataSourceId, table.schema, table.name]);

/** What a run was about, as it was recorded. */
export type Subject = {
  queryExecutionIds: string[];
  rowExecutionIds: string[];
  seenTables: SeenTable[];
};

/**
 * Tells of each of these runs whether what it said may go to a model now, and if so every table it
 * was about. It may while each of those tables is still allowed, their data sources still exist,
 * and those whose rows the model read still share rows.
 */
export async function shareableRuns(
  db: Db,
  runs: Subject[],
): Promise<(run: Subject) => SeenTable[] | undefined> {
  const ids = [
    ...new Set(runs.flatMap((run) => [...run.queryExecutionIds, ...run.rowExecutionIds])),
  ];
  const executions = new Map(
    ids.length === 0
      ? []
      : (
          await db
            .select({
              id: queryExecutions.id,
              tables: queryExecutions.tables,
              dataSourceId: dataSources.id,
              modelSharing: dataSources.modelSharing,
            })
            .from(queryExecutions)
            .innerJoin(dataSources, eq(dataSources.id, queryExecutions.dataSourceId))
            .where(and(inArray(queryExecutions.id, ids), isNull(dataSources.deletedAt)))
        ).map((each) => [each.id, each]),
  );
  const tablesOf = (run: Subject): SeenTable[] => [
    ...run.seenTables,
    ...[...run.queryExecutionIds, ...run.rowExecutionIds].flatMap((id) => {
      const found = executions.get(id);
      return (found?.tables ?? []).map(({ schema, name }) => ({
        dataSourceId: found?.dataSourceId ?? '',
        schema,
        name,
      }));
    }),
  ];
  const sources = [...new Set(runs.flatMap(tablesOf).map((table) => table.dataSourceId))];
  const allowed = new Set(
    sources.length === 0
      ? []
      : (
          await db
            .select({
              dataSourceId: allowedTables.dataSourceId,
              schema: allowedTables.schema,
              name: allowedTables.name,
            })
            .from(allowedTables)
            .innerJoin(dataSources, eq(dataSources.id, allowedTables.dataSourceId))
            .where(and(inArray(allowedTables.dataSourceId, sources), isNull(dataSources.deletedAt)))
        ).map(key),
  );
  return (run) => {
    const tables = tablesOf(run);
    const open =
      run.queryExecutionIds.every((id) => executions.has(id)) &&
      run.rowExecutionIds.every(
        (id) => executions.get(id)?.modelSharing === 'schema_and_results',
      ) &&
      tables.every((table) => allowed.has(key(table)));
    return open ? tables : undefined;
  };
}

/** Each table once. */
export const distinctTables = (tables: SeenTable[]): SeenTable[] => [
  ...new Map(tables.map((table) => [key(table), table])).values(),
];
