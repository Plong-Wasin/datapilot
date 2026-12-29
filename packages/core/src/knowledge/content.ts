import { guard, type SchemaObject, type TableName } from '@datapilot/connectors';
import type { KnowledgeType, knowledgeContentInput, TableReference } from '@datapilot/contracts';
import { dataSources, queryExecutions } from '@datapilot/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { z } from 'zod';
import { type Actor, can } from '../access/access.ts';
import { notFound, parseId } from '../access/errors.ts';
import { allowedObjects, type DataDeps, DIALECTS, latestSnapshot } from '../data-sources/index.ts';
import { AppError } from '../errors.ts';

/** A table, or one of its columns, that a version speaks about. */
export type Reference = Required<Pick<TableReference, 'dataSourceId' | 'schema' | 'table'>> & {
  column?: string;
  /** Found in the SQL, not named by the writer: it is looked for again at every save. */
  fromSql?: boolean;
};

export type Scope = {
  /** `null` for the organization. */
  workspaceId: string | null;
  /** `null` for the organization or the workspace. */
  dataSourceId: string | null;
};

export const referenceKey = ({ dataSourceId, schema, table, column }: Reference) =>
  JSON.stringify([dataSourceId, schema, table, column ?? null]);

export const tableKey = ({ schema, name }: TableName) => JSON.stringify([schema, name]);

const DETAILS: Partial<Record<KnowledgeType, string[]>> = {
  metric: ['sql', 'unit'],
  relationship: ['from', 'to'],
  query: ['sql'],
};

const invalid = (code: string, message: string, details?: Record<string, string>) =>
  new AppError(422, code, message, details);

/** Parses content as a route would, for callers that are not routes. */
export function parse<Schema extends z.ZodType>(
  schema: Schema,
  input: z.input<Schema>,
): z.output<Schema> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw invalid('VALIDATION', parsed.error.issues[0]?.message ?? 'The request is not valid');
}

export type Content = z.output<typeof knowledgeContentInput>;

/**
 * Content as it will be stored: checked for its type and scope, with every table it speaks about
 * in its references, those its SQL reads included (K9).
 */
export async function checkContent(
  deps: DataDeps,
  actor: Actor,
  scope: Scope,
  type: KnowledgeType,
  content: Content,
) {
  const { db } = deps;
  const { title, body, details, evidence, reason, impact } = content;
  const given = Object.keys(details).filter(
    (key) => details[key as keyof typeof details] !== undefined,
  );
  if (
    scope.workspaceId === null &&
    (content.references.length > 0 ||
      details.sql !== undefined ||
      details.from !== undefined ||
      details.to !== undefined ||
      evidence.tables?.length ||
      evidence.queryExecutionIds?.length)
  ) {
    throw invalid(
      'KNOWLEDGE_ORGANIZATION_TEXT_ONLY',
      'Organization knowledge is text only: no tables, SQL or evidence from a database',
    );
  }
  if (given.some((key) => !DETAILS[type]?.includes(key))) {
    throw invalid('KNOWLEDGE_DETAILS', `A ${type} does not have these details`);
  }
  if (type === 'query' && !details.sql) {
    throw invalid('KNOWLEDGE_DETAILS', 'A query needs its SQL');
  }
  const { from, to } = details;
  if (type === 'relationship' && (!from || !to || from.columns.length !== to.columns.length)) {
    throw invalid('KNOWLEDGE_DETAILS', 'A relationship needs two column lists of the same length');
  }
  if ((details.sql || type === 'relationship') && !scope.dataSourceId) {
    throw invalid('KNOWLEDGE_NEEDS_DATA_SOURCE', 'This applies to one data source: choose it');
  }

  const executions = await evidenceExecutions(deps, actor, scope, evidence.queryExecutionIds);
  const wanted: TableReference[] = [
    ...content.references,
    ...(evidence.tables ?? []),
    ...[from, to].flatMap((side) =>
      (side?.columns ?? []).map((column) => ({
        schema: side?.schema as string,
        table: side?.table as string,
        column,
      })),
    ),
  ];
  const references = new Map<string, Reference>();
  const add = (reference: Reference) => references.set(referenceKey(reference), reference);

  const known = new Map<string, SchemaObject[]>();
  for (const reference of wanted) {
    const dataSourceId = reference.dataSourceId ?? scope.dataSourceId;
    if (!dataSourceId) {
      throw invalid('KNOWLEDGE_REFERENCE', 'Say which data source each table belongs to', {
        reason: 'source_missing',
      });
    }
    if (scope.dataSourceId && dataSourceId !== scope.dataSourceId) {
      throw invalid('KNOWLEDGE_REFERENCE', 'This item speaks about its own data source only', {
        reason: 'other_source',
      });
    }
    let objects = known.get(dataSourceId);
    if (!objects) {
      const source = await referencedSource(deps, actor, scope, dataSourceId);
      // Whoever does not manage data sources cannot tell a closed table from a missing one (D4).
      const manages = can(actor, 'datasource.manage', {
        organizationId: actor.organizationId,
        workspaceId: source.workspaceId,
      });
      objects = manages
        ? ((await latestSnapshot(db, source.id))?.objects ?? [])
        : await allowedObjects(db, source.id);
      known.set(dataSourceId, objects);
    }
    const table = objects.find(
      (object) => object.schema === reference.schema && object.name === reference.table,
    );
    const column = reference.column;
    if (!table || (column !== undefined && !table.columns.some((each) => each.name === column))) {
      const name = [reference.schema, reference.table, column].filter(Boolean).join('.');
      throw invalid('KNOWLEDGE_REFERENCE', `"${name}" is not in the latest schema`, {
        reason: 'not_in_schema',
        name,
      });
    }
    add({
      dataSourceId,
      schema: reference.schema,
      table: reference.table,
      ...(column !== undefined && { column }),
    });
  }

  for (const execution of executions) {
    for (const { schema, name } of execution.tables) {
      add({ dataSourceId: execution.dataSourceId, schema, table: name });
    }
  }

  if (details.sql && scope.dataSourceId) {
    const source = await referencedSource(deps, actor, scope, scope.dataSourceId);
    const tables = (await allowedObjects(db, source.id)).map(({ schema, name, columns }) => ({
      schema,
      name,
      columns: columns.map((column) => column.name),
    }));
    const options = { dialect: DIALECTS[source.type], parser: deps.parser };
    const verdict = await guard(details.sql, { ...options, tables });
    if (!verdict.ok) {
      throw invalid('SQL_REFUSED', verdict.message, {
        reason: verdict.reason,
        ...(verdict.name !== undefined && { name: verdict.name }),
      });
    }
    const statement = details.sql.toLowerCase();
    for (const { schema, name } of verdict.tables) {
      add({ dataSourceId: source.id, schema, table: name });
      const read = tables.find((table) => table.schema === schema && table.name === name);
      for (const column of read?.columns ?? []) {
        if (!statement.includes(column.toLowerCase())) continue;
        // It uses the column when it would not pass without it.
        const without = tables.map((table) =>
          table === read
            ? { ...table, columns: table.columns.filter((each) => each !== column) }
            : table,
        );
        if ((await guard(details.sql, { ...options, tables: without })).ok) continue;
        const found = { dataSourceId: source.id, schema, table: name, column };
        if (!references.has(referenceKey(found))) add({ ...found, fromSql: true });
      }
    }
  }

  return {
    title,
    body,
    details,
    references: [...references.values()],
    evidence,
    reason: reason ?? null,
    impact: impact ?? null,
  };
}

/** A data source of the item's own workspace that still exists (T4). */
export async function referencedSource(
  deps: Pick<DataDeps, 'db'>,
  actor: Actor,
  scope: Pick<Scope, 'workspaceId'>,
  dataSourceId: string,
) {
  if (!scope.workspaceId) throw notFound();
  const [source] = await deps.db
    .select()
    .from(dataSources)
    .where(
      and(
        eq(dataSources.id, parseId(dataSourceId)),
        eq(dataSources.organizationId, actor.organizationId),
        eq(dataSources.workspaceId, scope.workspaceId),
        isNull(dataSources.deletedAt),
      ),
    );
  if (!source) throw notFound();
  return source;
}

async function evidenceExecutions(
  deps: Pick<DataDeps, 'db'>,
  actor: Actor,
  scope: Scope,
  ids: string[] = [],
) {
  const wanted = [...new Set(ids.map(parseId))];
  if (wanted.length === 0 || !scope.workspaceId) return [];
  const found = await deps.db
    .select({ tables: queryExecutions.tables, dataSourceId: queryExecutions.dataSourceId })
    .from(queryExecutions)
    .where(
      and(
        inArray(queryExecutions.id, wanted),
        eq(queryExecutions.organizationId, actor.organizationId),
        eq(queryExecutions.workspaceId, scope.workspaceId),
        scope.dataSourceId ? eq(queryExecutions.dataSourceId, scope.dataSourceId) : undefined,
      ),
    );
  if (found.length !== wanted.length) throw notFound();
  return found;
}
