// What the conversation screen needs before a question: whether one can be answered at all, and questions
// worth asking. The questions are built from the allowed tables alone, with no model call; the
// web words them in the reader's language.
import type { SchemaObject } from '@datapilot/connectors';
import type { Actor } from '../access/access.ts';
import { listAllowedTables, listDataSources } from '../data-sources/index.ts';
import { AppError } from '../errors.ts';
import { type ModelDeps, modelsForRun } from '../model-settings/index.ts';

export type ExampleQuestion = {
  kind: 'count' | 'monthly' | 'total' | 'top';
  dataSourceId: string;
  table: string;
  /** The number column of a `total`. */
  column?: string;
  /** The table a `top` ranks. */
  by?: string;
};

export const MAX_EXAMPLE_QUESTIONS = 4;

/** A comment longer than this is a description, not a name. */
const NAME_LENGTH = 40;

/** What a table or a column is called in a question: its comment when that is short. */
function named({ name, comment }: { name: string; comment: string | null }): string {
  const own = comment?.trim();
  return own && own.length <= NAME_LENGTH && !/[\r\n]/.test(own) ? own : name.replaceAll('_', ' ');
}

const DATE = /^(date|datetime|datetime2|smalldatetime|datetimeoffset|timestamp)\b/i;
const NUMBER = /^(numeric|decimal|money|smallmoney|real|double|float)\b/i;

/** Every question this table can carry, the most telling first. */
function questions(
  table: SchemaObject,
  tables: SchemaObject[],
): Omit<ExampleQuestion, 'dataSourceId' | 'table'>[] {
  const keys = new Set([...table.primaryKey, ...table.foreignKeys.flatMap((key) => key.columns)]);
  const amount = table.columns.find((each) => NUMBER.test(each.dataType) && !keys.has(each.name));
  const parent = table.foreignKeys.find((key) => key.referencedTable !== table.name);
  const referenced = tables.find(
    (each) => each.schema === parent?.referencedSchema && each.name === parent.referencedTable,
  );
  return [
    ...(table.columns.some((each) => DATE.test(each.dataType))
      ? [{ kind: 'monthly' as const }]
      : []),
    ...(amount ? [{ kind: 'total' as const, column: named(amount) }] : []),
    ...(parent
      ? [
          {
            kind: 'top' as const,
            by: named(referenced ?? { name: parent.referencedTable, comment: null }),
          },
        ]
      : []),
    { kind: 'count' as const },
  ];
}

/** One from each table in turn, starting with the tables that can carry the most. */
function choose(sources: { id: string; tables: SchemaObject[] }[]): ExampleQuestion[] {
  const lists = sources
    .flatMap((source) =>
      source.tables.map((table) =>
        questions(table, source.tables).map((question) => ({
          ...question,
          dataSourceId: source.id,
          table: named(table),
        })),
      ),
    )
    .sort((a, b) => b.length - a.length);
  const found: ExampleQuestion[] = [];
  for (
    let turn = 0;
    found.length < MAX_EXAMPLE_QUESTIONS && lists.some((list) => list[turn]);
    turn++
  ) {
    for (const list of lists) {
      const next = list[turn];
      if (next && found.length < MAX_EXAMPLE_QUESTIONS) found.push(next);
    }
  }
  return found;
}

/** Whether a model is chosen and reachable by name. Nothing is sent to a provider. */
async function hasModel(deps: ModelDeps, actor: Actor, workspaceId: string): Promise<boolean> {
  try {
    await modelsForRun(deps, actor, workspaceId, 'analysis');
    return true;
  } catch (error) {
    if (error instanceof AppError && error.code === 'NO_MODEL') return false;
    throw error;
  }
}

export async function conversationSetup(deps: ModelDeps, actor: Actor, workspaceId: string) {
  const sources = await listDataSources(deps.db, actor, workspaceId);
  const withTables = await Promise.all(
    sources.map(async ({ id, name, sample }) => ({
      id,
      name,
      sample,
      tables: await listAllowedTables(deps.db, actor, workspaceId, id),
    })),
  );
  return {
    hasModel: await hasModel(deps, actor, workspaceId),
    dataSources: withTables.map(({ tables, ...source }) => ({
      ...source,
      allowedTables: tables.length,
    })),
    exampleQuestions: choose(withTables),
  };
}
