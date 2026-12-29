import { randomUUID } from 'node:crypto';
import { createConnector, type SchemaObject, type WritePrivilege } from '@datapilot/connectors';
import type {
  DataSourceInput,
  DataSourceTestInput,
  DataSourceUpdateInput,
} from '@datapilot/contracts';
import {
  agentRuns,
  allowedTables,
  dataSources,
  queryExecutions,
  queryResults,
  schemaSnapshots,
} from '@datapilot/db';
import { and, asc, desc, eq, isNull, or, sql } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { notFound, parseId } from '../access/errors.ts';
import {
  changeOrganization,
  type Db,
  type Executor,
  requireWorkspace,
  type Tx,
} from '../access/load.ts';
import { recordAudit } from '../audit/index.ts';
import { AppError } from '../errors.ts';
import { encryptSecret } from '../secrets/index.ts';
import { cleanError, type DataDeps, openConnector, secretContext } from './deps.ts';

export * from './deps.ts';

export type DataSource = typeof dataSources.$inferSelect;

/** What a workspace admin sees: everything except the password and its ciphertext. */
function details(source: DataSource) {
  const { passwordCiphertext, revision, deletedAt, organizationId, ...shown } = source;
  return shown;
}

/** What someone who may only query sees: nothing about the connection. */
const summary = ({ id, name, type, status, sample }: DataSource) => ({
  id,
  name,
  type,
  status,
  sample,
});

const inWorkspace = (actor: Actor, workspaceId: string) =>
  and(
    eq(dataSources.organizationId, actor.organizationId),
    eq(dataSources.workspaceId, workspaceId),
    isNull(dataSources.deletedAt),
  );

/** The data source, when the actor may do this in its workspace and it belongs there. */
export async function requireDataSource(
  db: Executor,
  actor: Actor,
  workspaceId: string,
  dataSourceId: string,
  permission: 'datasource.manage' | 'query.run',
): Promise<DataSource> {
  const workspace = await requireWorkspace(db, actor, workspaceId, permission);
  const [source] = await db
    .select()
    .from(dataSources)
    .where(and(eq(dataSources.id, parseId(dataSourceId)), inWorkspace(actor, workspace.id)));
  if (!source) throw notFound();
  return source;
}

/** The columns every child row of a data source carries. */
export const ownerColumns = (source: DataSource) => ({
  organizationId: source.organizationId,
  workspaceId: source.workspaceId,
  dataSourceId: source.id,
});

export async function listDataSources(db: Db, actor: Actor, workspaceId: string) {
  const workspace = await requireWorkspace(db, actor, workspaceId, 'query.run');
  const found = await db
    .select()
    .from(dataSources)
    .where(inWorkspace(actor, workspace.id))
    .orderBy(asc(dataSources.createdAt));
  return found.map(summary);
}

export async function getDataSource(db: Db, actor: Actor, workspaceId: string, id: string) {
  return details(await requireDataSource(db, actor, workspaceId, id, 'datasource.manage'));
}

const auditTarget = (source: DataSource) => ({
  targetType: 'data_source' as const,
  targetId: source.id,
  workspaceId: source.workspaceId,
});

const recordUnverifiedTls = (tx: Tx, actor: Actor, source: DataSource) =>
  recordAudit(tx, actor, {
    ...auditTarget(source),
    action: 'data_source.tls_verification_disabled',
    changedFields: ['tls'],
  });

export function createDataSource(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string,
  input: DataSourceInput,
  /** Set only by the server, for the sample it connects itself: a request cannot reach it. */
  origin: { sample?: boolean } = {},
) {
  return changeOrganization(deps.db, actor, async (tx, current) => {
    const workspace = await requireWorkspace(tx, current, workspaceId, 'datasource.manage');
    const id = randomUUID();
    const {
      password,
      sample: _ignored,
      ...fields
    } = input as DataSourceInput & { sample?: unknown };
    const [source] = await tx
      .insert(dataSources)
      .values({
        ...fields,
        id,
        ca: fields.ca || null,
        sample: origin.sample === true,
        organizationId: current.organizationId,
        workspaceId: workspace.id,
        passwordCiphertext: encryptSecret(deps.keyring, password, secretContext(id)),
      })
      .returning();
    if (!source) throw new Error('data source was not inserted');
    await recordAudit(tx, current, {
      ...auditTarget(source),
      action: 'data_source.created',
      changedFields: Object.keys(input),
    });
    if (source.tls !== 'verify') await recordUnverifiedTls(tx, current, source);
    return details(source);
  });
}

/** Where the saved password would be sent. */
const TARGET = ['host', 'port', 'database', 'user'] as const;

/**
 * Marks every agent run that was about this data source with a table that can never be allowed, so
 * that what it said about the old database is withheld from models even when tables of the same
 * names are allowed in the new one.
 */
async function sealRuns(tx: Tx, source: { id: string; workspaceId: string }) {
  const seal = JSON.stringify([{ dataSourceId: source.id, schema: '', name: '' }]);
  const saw = JSON.stringify([{ dataSourceId: source.id }]);
  const executions = sql`select ${queryExecutions.id}::text from ${queryExecutions} where ${queryExecutions.dataSourceId} = ${source.id}`;
  await tx
    .update(agentRuns)
    .set({ seenTables: sql`${agentRuns.seenTables} || ${seal}::jsonb` })
    .where(
      and(
        eq(agentRuns.workspaceId, source.workspaceId),
        or(
          sql`${agentRuns.seenTables} @> ${saw}::jsonb`,
          sql`exists (select 1 from jsonb_array_elements_text(${agentRuns.queryExecutionIds} || ${agentRuns.rowExecutionIds}) as used (id) where used.id in (${executions}))`,
        ),
      ),
    );
}

export function updateDataSource(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string,
  id: string,
  input: DataSourceUpdateInput,
) {
  return changeOrganization(deps.db, actor, async (tx, current) => {
    const source = await requireDataSource(tx, current, workspaceId, id, 'datasource.manage');
    const {
      password,
      sample: _ignored,
      ...fields
    } = input as DataSourceUpdateInput & {
      sample?: unknown;
    };
    const ca = fields.ca === undefined ? undefined : fields.ca || null;
    const next = { ...fields, ca };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(
      (key) => next[key] !== undefined && next[key] !== source[key],
    );
    const movesPassword = TARGET.some((key) => changed.includes(key));
    if (movesPassword && !password) {
      throw new AppError(
        400,
        'PASSWORD_REQUIRED',
        'Enter the password again to change the host, port, database or user',
      );
    }
    const reconnects =
      password !== undefined || movesPassword || changed.includes('tls') || changed.includes('ca');
    if (!reconnects && changed.length === 0) return details(source);
    const [updated] = await tx
      .update(dataSources)
      .set({
        ...next,
        ...(password
          ? { passwordCiphertext: encryptSecret(deps.keyring, password, secretContext(source.id)) }
          : {}),
        ...(reconnects
          ? {
              // Other connection details: this is no longer known to be the made-up data.
              sample: false,
              revision: source.revision + 1,
              status: 'untested' as const,
              testedAt: null,
              testCode: null,
            }
          : {}),
      })
      .where(eq(dataSources.id, source.id))
      .returning();
    if (!updated) throw notFound();
    // Another database: what was allowed and read there says nothing about this one.
    if (changed.some((key) => key === 'host' || key === 'port' || key === 'database')) {
      await tx.delete(allowedTables).where(eq(allowedTables.dataSourceId, source.id));
      await tx.delete(schemaSnapshots).where(eq(schemaSnapshots.dataSourceId, source.id));
      await sealRuns(tx, source);
    }
    await recordAudit(tx, current, {
      ...auditTarget(updated),
      action: 'data_source.updated',
      changedFields: password ? [...changed, 'password'] : changed,
    });
    if (source.tls === 'verify' && updated.tls !== 'verify') {
      await recordUnverifiedTls(tx, current, updated);
    }
    return details(updated);
  });
}

export function deleteDataSource(db: Db, actor: Actor, workspaceId: string, id: string) {
  return changeOrganization(db, actor, async (tx, current) => {
    const source = await requireDataSource(tx, current, workspaceId, id, 'datasource.manage');
    await tx
      .update(dataSources)
      .set({ deletedAt: new Date(), passwordCiphertext: '' })
      .where(eq(dataSources.id, source.id));
    for (const table of [allowedTables, schemaSnapshots, queryResults]) {
      await tx.delete(table).where(eq(table.dataSourceId, source.id));
    }
    await recordAudit(tx, current, { ...auditTarget(source), action: 'data_source.deleted' });
  });
}

export type ConnectionTest =
  | { ok: true; serverVersion: string; canWrite: boolean; writePrivileges: WritePrivilege[] }
  | { ok: false; code: string; message: string };

async function report(
  deps: DataDeps,
  open: () => Promise<ReturnType<typeof createConnector>>,
): Promise<ConnectionTest> {
  let connector: ReturnType<typeof createConnector> | undefined;
  try {
    connector = await open();
    const found = await connector.testConnection({ timeoutMs: deps.limits.testTimeoutMs });
    return { ok: true, ...found };
  } catch (error) {
    return { ok: false, ...cleanError(error) };
  } finally {
    await connector?.close();
  }
}

/** Tests settings before they are saved. Nothing is stored. */
export async function testConnectionSettings(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string,
  input: DataSourceTestInput,
): Promise<ConnectionTest> {
  await requireWorkspace(deps.db, actor, workspaceId, 'datasource.manage');
  const { type, ...settings } = input;
  return report(deps, async () =>
    createConnector(type, settings, { network: await deps.network() }),
  );
}

export async function testDataSource(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string,
  id: string,
): Promise<ConnectionTest> {
  const source = await requireDataSource(deps.db, actor, workspaceId, id, 'datasource.manage');
  const result = await report(deps, () => openConnector(deps, source));
  await deps.db
    .update(dataSources)
    .set({
      status: !result.ok ? 'failed' : result.canWrite ? 'write_capable' : 'ready',
      testCode: result.ok ? null : result.code,
      testedAt: new Date(),
    })
    .where(and(eq(dataSources.id, source.id), eq(dataSources.revision, source.revision)));
  return result;
}

export async function latestSnapshot(db: Executor, dataSourceId: string) {
  const [found] = await db
    .select()
    .from(schemaSnapshots)
    .where(eq(schemaSnapshots.dataSourceId, dataSourceId))
    .orderBy(desc(schemaSnapshots.createdAt))
    .limit(1);
  return found && { ...found, objects: found.objects as SchemaObject[] };
}

const key = (table: { schema: string; name: string }) => JSON.stringify([table.schema, table.name]);

/** The allowed tables as the latest snapshot describes them. Nothing else is visible (D4). */
export async function allowedObjects(db: Executor, dataSourceId: string): Promise<SchemaObject[]> {
  const snapshot = await latestSnapshot(db, dataSourceId);
  const allowed = await db
    .select()
    .from(allowedTables)
    .where(eq(allowedTables.dataSourceId, dataSourceId));
  const names = new Set(allowed.map(key));
  return (snapshot?.objects ?? []).filter((object) => names.has(key(object)));
}

/** For everyone who may query: allowed tables and their columns. */
export async function listAllowedTables(db: Db, actor: Actor, workspaceId: string, id: string) {
  const source = await requireDataSource(db, actor, workspaceId, id, 'query.run');
  const objects = await allowedObjects(db, source.id);
  const names = new Set(objects.map(key));
  return objects.map((object) => ({
    ...object,
    // A key to a table that is not allowed would reveal it.
    foreignKeys: object.foreignKeys.filter((fk) =>
      names.has(key({ schema: fk.referencedSchema, name: fk.referencedTable })),
    ),
  }));
}

/** For the admin who chooses: every table of the latest snapshot, and what changed in it. */
export async function getSchema(db: Db, actor: Actor, workspaceId: string, id: string) {
  const source = await requireDataSource(db, actor, workspaceId, id, 'datasource.manage');
  const snapshot = await latestSnapshot(db, source.id);
  if (!snapshot) return null;
  const allowed = new Set((await allowedObjects(db, source.id)).map(key));
  return {
    createdAt: snapshot.createdAt,
    difference: snapshot.difference,
    tables: snapshot.objects.map((object) => ({ ...object, allowed: allowed.has(key(object)) })),
  };
}

/** Replaces the allowed tables of a data source. */
export function setAllowedTables(
  db: Db,
  actor: Actor,
  workspaceId: string,
  id: string,
  tables: { schema: string; name: string }[],
) {
  return changeOrganization(db, actor, async (tx, current) => {
    const source = await requireDataSource(tx, current, workspaceId, id, 'datasource.manage');
    const snapshot = await latestSnapshot(tx, source.id);
    if (!snapshot) throw new AppError(409, 'NOT_SYNCED', 'Sync the schema first');
    const objects = new Map(snapshot.objects.map((object) => [key(object), object]));
    const chosen = [...new Set(tables.map(key))].map((name) => {
      // T4: a table named in a body must be one of this data source.
      const object = objects.get(name);
      if (!object) throw notFound();
      if (object.kind !== 'table' && object.kind !== 'view') {
        throw new AppError(422, 'NOT_ALLOWABLE', 'Synonyms and foreign tables cannot be allowed');
      }
      return {
        ...ownerColumns(source),
        schema: object.schema,
        name: object.name,
        kind: object.kind,
      };
    });
    await tx.delete(allowedTables).where(eq(allowedTables.dataSourceId, source.id));
    if (chosen.length > 0) await tx.insert(allowedTables).values(chosen);
    await recordAudit(tx, current, {
      ...auditTarget(source),
      action: 'data_source.tables_allowed',
      changedFields: ['allowedTables'],
    });
  });
}
