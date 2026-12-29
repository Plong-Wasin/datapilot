// The analyst's tools. Each calls the core functions as the actor of the run, so none can do
// more than that member (R3). A tool result goes to the model; what `remember` returns is what
// the stored transcript keeps of it, so that no row outlives its result or the access to it.
import type { SchemaObject } from '@datapilot/connectors';
import { agentRuns, knowledgeVersions, queryExecutions, queryResults } from '@datapilot/db';
import { and, count, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { notFound, parseId } from '../access/errors.ts';
import type { RunTool, ToolContext } from '../agent-runs/tools.ts';
import {
  type DataDeps,
  listAllowedTables,
  listDataSources,
  requireDataSource,
} from '../data-sources/index.ts';
import { AppError } from '../errors.ts';
import { openVersions } from '../knowledge/read.ts';
import { executeQuery, readResult } from '../query-execution/index.ts';
import { checkAnswer, textProgram } from './answer.ts';
import { knowledgeTools } from './knowledge.ts';
import { TOOL_VERSION, tool, words } from './tool.ts';

export { TOOL_VERSION } from './tool.ts';

/** Queries of one run that may be refused or fail before it has to stop trying. */
export const MAX_FAILED_QUERIES = 4;

const TABLES_PER_SEARCH = 30;
const ROWS_PER_READ = 100;
const MAX_ROW_CHARS = 20_000;

const NO_TABLES = 'No table is open for questions. A workspace admin can allow tables.';
const NOT_SHARED =
  'This data source shares only its schema with models, so you cannot see the rows. Cite the result by its id in the answer.';

/** Such as `select 9000000 as revenue`: the number is the model's own. */
const NO_TABLE_READ = new AppError(
  422,
  'ANSWER_REFUSED',
  'The answer was not accepted: it cites a result that read no table. Query the data, or answer with "limit".',
);

const tableName = z.object({ schema: z.string(), name: z.string() });

/** Schema text is read anew each time: a table may no longer be allowed (D4). */
const forgetSchema = () => ({ v: TOOL_VERSION, omitted: 'Call again to read the current schema.' });

function relevance(table: SchemaObject, terms: string[]): number {
  const text = [
    table.schema,
    table.name,
    table.comment,
    ...table.columns.flatMap((column) => [column.name, column.comment]),
  ]
    .join(' ')
    .toLowerCase();
  return terms.filter((term) => text.includes(term)).length;
}

export function analystTools(data: DataDeps): RunTool[] {
  const { db } = data;

  const allowed = (context: ToolContext, dataSourceId: string) =>
    listAllowedTables(db, context.actor, context.workspaceId, dataSourceId);

  /** Told before the model is shown these, so that a later run can check them again. */
  const seen = (context: ToolContext, dataSourceId: string, tables: SchemaObject[]) =>
    context.addSeenTables(
      tables.map(({ schema, name }) => ({ dataSourceId: parseId(dataSourceId), schema, name })),
    );

  /** The executions of every run of this conversation, this one included. */
  const ofConversation = (context: ToolContext) =>
    sql`(select jsonb_array_elements_text(${agentRuns.queryExecutionIds}) from ${agentRuns} where ${agentRuns.conversationId} = ${context.conversationId})`;

  /** A page of a result of this conversation, while the actor may still read it (Q9). */
  async function readOwn(
    context: ToolContext,
    resultId: string,
    page: { offset: number; limit: number },
  ) {
    const [found] = await db
      .select({
        id: queryResults.id,
        executionId: queryResults.executionId,
        tables: queryResults.tables,
      })
      .from(queryResults)
      .where(
        and(
          eq(queryResults.id, parseId(resultId)),
          sql`${queryResults.executionId}::text in ${ofConversation(context)}`,
        ),
      );
    if (!found) throw notFound();
    const read = await readResult(db, context.actor, context.workspaceId, found.id, page);
    return { ...read, executionId: found.executionId, tables: found.tables };
  }

  async function failedQueries(context: ToolContext): Promise<number> {
    const [found] = await db
      .select({ failed: count() })
      .from(queryExecutions)
      .where(
        and(
          ne(queryExecutions.outcome, 'succeeded'),
          sql`${queryExecutions.id}::text in (select jsonb_array_elements_text(${agentRuns.queryExecutionIds}) from ${agentRuns} where ${agentRuns.id} = ${context.runId})`,
        ),
      );
    return found?.failed ?? 0;
  }

  return [
    ...knowledgeTools(data, async (context, resultId) => {
      const found = await readOwn(context, resultId, { offset: 0, limit: 0 });
      return found.executionId;
    }),
    tool({
      name: 'search_schema',
      description:
        'Find tables that are open for questions, in every data source of the workspace. Returns table and column names.',
      inputSchema: z.object({ query: z.string().max(1000) }),
      remember: forgetSchema,
      run: async ({ query }, context) => {
        const terms = words(query);
        const sources = await listDataSources(db, context.actor, context.workspaceId);
        const found = await Promise.all(
          sources.map(async (source) => {
            const tables = await allowed(context, source.id);
            const scored = tables.map((table) => ({ table, score: relevance(table, terms) }));
            const matching = scored.filter((each) => each.score > 0);
            // Nothing matches: the question may use other words than the schema, so show all.
            const matched = (matching.length > 0 ? matching : scored)
              .sort((a, b) => b.score - a.score)
              .slice(0, TABLES_PER_SEARCH)
              .map(({ table }) => table);
            return {
              matched,
              shown: {
                dataSourceId: source.id,
                name: source.name,
                database: source.type,
                allowedTables: tables.length,
                tables: matched.map((table) => ({
                  schema: table.schema,
                  name: table.name,
                  comment: table.comment,
                  columns: table.columns.map((column) => column.name),
                })),
              },
            };
          }),
        );
        for (const { shown, matched } of found) await seen(context, shown.dataSourceId, matched);
        const dataSources = found.map(({ shown }) => shown);
        const empty = dataSources.every((source) => source.allowedTables === 0);
        return { data: { dataSources }, ...(empty ? { note: NO_TABLES } : {}) };
      },
    }),
    tool({
      name: 'get_table_info',
      description: 'The columns, types, comments and keys of allowed tables.',
      inputSchema: z.object({
        dataSourceId: z.string(),
        tables: z.array(tableName).min(1).max(20),
      }),
      remember: forgetSchema,
      run: async ({ dataSourceId, tables }, context) => {
        const objects = await allowed(context, dataSourceId);
        const found = tables.map((wanted) =>
          objects.find((each) => each.schema === wanted.schema && each.name === wanted.name),
        );
        const known = found.filter((table) => table !== undefined);
        await seen(context, dataSourceId, known);
        return {
          data: {
            tables: known.map(({ foreignKeys, ...table }) => table),
            notAllowedOrUnknown: tables.filter((_, index) => !found[index]),
          },
        };
      },
    }),
    tool({
      name: 'get_relationships',
      description:
        'The foreign keys between allowed tables, to join them. Name tables to see only theirs.',
      inputSchema: z.object({
        dataSourceId: z.string(),
        tables: z.array(tableName).max(20).optional(),
      }),
      remember: forgetSchema,
      run: async ({ dataSourceId, tables }, context) => {
        const wanted = (schema: string, name: string) =>
          !tables?.length || tables.some((each) => each.schema === schema && each.name === name);
        const objects = await allowed(context, dataSourceId);
        const relationships = objects.flatMap((table) =>
          table.foreignKeys
            .filter(
              (key) =>
                wanted(table.schema, table.name) ||
                wanted(key.referencedSchema, key.referencedTable),
            )
            .map((key) => ({
              kind: 'foreign key',
              from: { schema: table.schema, name: table.name, columns: key.columns },
              to: {
                schema: key.referencedSchema,
                name: key.referencedTable,
                columns: key.referencedColumns,
              },
            })),
        );
        const named = relationships.flatMap(({ from, to }) => [from, to]);
        await seen(
          context,
          dataSourceId,
          objects.filter((table) =>
            named.some((each) => each.schema === table.schema && each.name === table.name),
          ),
        );
        return { data: { relationships } };
      },
    }),
    tool({
      name: 'execute_query',
      description:
        'Run one SELECT on a data source. Returns a result id, the columns and the row count, or why it was refused or failed.',
      inputSchema: z.object({ dataSourceId: z.string(), sql: z.string().min(1) }),
      run: async ({ dataSourceId, sql: statement }, context) => {
        if ((await failedQueries(context)) >= MAX_FAILED_QUERIES) {
          throw new AppError(
            429,
            'QUERY_ATTEMPTS',
            `${MAX_FAILED_QUERIES} queries were refused or failed. Run no more: ask the member, or answer with "limit".`,
          );
        }
        const report = await executeQuery(
          data,
          context.actor,
          context.workspaceId,
          dataSourceId,
          statement,
          { signal: context.signal, recorded: context.addQueryExecution },
        );
        const { outcome, resultId, rowCount, truncated, error } = report;
        if (!resultId) return { outcome, error };
        const { columns } = await readOwn(context, resultId, { offset: 0, limit: 0 });
        return { outcome, resultId, rowCount, truncated, data: { columns } };
      },
    }),
    tool({
      name: 'get_query_result',
      description:
        'Read rows of a query result of this conversation, if its data source shares rows.',
      inputSchema: z.object({
        resultId: z.string(),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(ROWS_PER_READ).default(50),
      }),
      remember: (output) => {
        const { data: read, ...kept } = output as { data: { columns: unknown } };
        return { ...kept, data: { columns: read.columns } };
      },
      run: async ({ resultId, offset, limit }, context) => {
        const page = await readOwn(context, resultId, { offset, limit });
        // Read at each call: the choice may have changed since the query ran (D8).
        const source = await requireDataSource(
          db,
          context.actor,
          context.workspaceId,
          page.dataSourceId,
          'query.run',
        );
        const summary = {
          resultId: page.resultId,
          rowCount: page.totalRows,
          truncated: page.truncated,
        };
        if (source.modelSharing !== 'schema_and_results') {
          return { ...summary, data: { columns: page.columns }, note: NOT_SHARED };
        }
        await context.addRowExecution(page.executionId);
        let size = 0;
        const end = page.rows.findIndex((row) => {
          size += JSON.stringify(row).length;
          return size > MAX_ROW_CHARS;
        });
        const rows = end < 0 ? page.rows : page.rows.slice(0, end);
        const next = offset + rows.length;
        return {
          ...summary,
          data: { columns: page.columns, rows },
          ...(next < page.totalRows ? { nextOffset: next } : {}),
          ...(end >= 0 ? { note: 'Rows were left out for size. Select less.' } : {}),
        };
      },
    }),
    tool({
      name: 'ask_person',
      description:
        'Ask the member one question when theirs can mean different things. Ends the run.',
      inputSchema: z.object({ question: z.string().min(1).max(2000) }),
      run: async ({ question }, context) => {
        context.conclude(textProgram(question));
        return { sent: true };
      },
    }),
    tool({
      name: 'answer',
      description:
        'Give the answer and end the run. Pass "program" (an OpenUI Lang program that cites query results) or "limit" (what you cannot answer and why), not both.',
      inputSchema: z.object({
        program: z.string().optional(),
        limit: z.string().max(2000).optional(),
      }),
      run: async ({ program, limit }, context) => {
        if (program && !limit) {
          const [used] = await db
            .select({ versions: agentRuns.knowledgeVersionIds, question: agentRuns.question })
            .from(agentRuns)
            .where(eq(agentRuns.id, context.runId));
          // The database may have moved since the run read them.
          const open = await openVersions(
            db,
            context.actor,
            context.workspaceId,
            used?.versions ?? [],
          );
          await checkAnswer(
            program,
            async (resultId) => {
              try {
                const found = await readOwn(context, resultId, { offset: 0, limit: 0 });
                if (found.tables.length === 0) throw NO_TABLE_READ;
                // The answer keeps the id as written: it has to be the one of the result.
                if (found.resultId !== resultId) return undefined;
                return { columns: found.columns, rowCount: found.totalRows };
              } catch (error) {
                if (error instanceof AppError && error !== NO_TABLE_READ) return undefined;
                throw error;
              }
            },
            new Set(used?.versions.filter((id) => open.get(id)?.moved === false)),
            {
              question: used?.question ?? '',
              definitions: async (versionIds) =>
                (
                  await db
                    .select({
                      title: knowledgeVersions.title,
                      body: knowledgeVersions.body,
                      details: knowledgeVersions.details,
                    })
                    .from(knowledgeVersions)
                    .where(inArray(knowledgeVersions.id, versionIds))
                ).map(
                  ({ title, body, details }) => `${title}\n${body}\n${JSON.stringify(details)}`,
                ),
            },
          );
          context.conclude(program);
        } else if (limit && !program) {
          context.conclude(textProgram(limit));
        } else {
          throw new AppError(422, 'ANSWER_REFUSED', 'Pass either "program" or "limit".');
        }
        return { sent: true };
      },
    }),
  ];
}
