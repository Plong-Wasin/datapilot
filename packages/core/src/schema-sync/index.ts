import { randomUUID } from 'node:crypto';
import { allowedTables, dataSources, schemaSnapshots, schemaSyncs } from '@datapilot/db';
import { and, desc, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import type { Db } from '../access/load.ts';
import {
  cleanError,
  type DataDeps,
  latestSnapshot,
  openConnector,
  ownerColumns,
  requireDataSource,
} from '../data-sources/index.ts';
import { AppError } from '../errors.ts';
import { compareSchemas } from './difference.ts';

export * from './difference.ts';

/** Where a requested sync is handed to the worker. The job holds the id only. */
export type SyncQueue = { enqueue: (syncId: string) => Promise<void> };

/** A queued sync this old has lost its job. */
const QUEUED_STALE_MS = 3_600_000;

/** Failures that trying again cannot mend. */
const FINAL = new Set([
  'address_refused',
  'auth_failed',
  'credential_unreadable',
  'database_not_found',
  'permission_denied',
  'tls_failed',
]);

const olderThan = (ms: number) => sql`now() - ${ms} * interval '1 millisecond'`;

/**
 * Closes syncs whose worker or job is gone, so that they block nothing for ever. A held sync gets
 * longer than its claim lasts: its job comes back for it one claim later.
 */
async function expireStale(deps: DataDeps, dataSourceId: string) {
  await deps.db
    .update(schemaSyncs)
    .set({
      status: 'failed',
      claim: null,
      finishedAt: sql`now()`,
      errorCode: 'abandoned',
      errorMessage: 'The sync stopped before it finished. Start it again.',
    })
    .where(
      and(
        eq(schemaSyncs.dataSourceId, dataSourceId),
        or(
          and(
            eq(schemaSyncs.status, 'running'),
            lt(schemaSyncs.heartbeatAt, olderThan(3 * deps.limits.syncStaleMs)),
          ),
          and(
            eq(schemaSyncs.status, 'queued'),
            lt(schemaSyncs.createdAt, olderThan(QUEUED_STALE_MS)),
          ),
        ),
      ),
    );
}

const isDuplicate = (error: unknown) =>
  [error, (error as { cause?: unknown }).cause].some(
    (item) => (item as { code?: string } | undefined)?.code === '23505',
  );

export async function requestSync(
  deps: DataDeps,
  queue: SyncQueue,
  actor: Actor,
  workspaceId: string,
  dataSourceId: string,
) {
  const source = await requireDataSource(
    deps.db,
    actor,
    workspaceId,
    dataSourceId,
    'datasource.manage',
  );
  await expireStale(deps, source.id);
  let id: string;
  try {
    id = randomUUID();
    await deps.db
      .insert(schemaSyncs)
      .values({ id, ...ownerColumns(source), requestedByUserId: actor.userId });
  } catch (error) {
    if (!isDuplicate(error)) throw error;
    throw new AppError(409, 'SYNC_IN_PROGRESS', 'A sync of this data source is already running');
  }
  try {
    await queue.enqueue(id);
  } catch {
    const message = 'The sync could not be queued. Try again shortly.';
    await deps.db
      .update(schemaSyncs)
      .set({
        status: 'failed',
        finishedAt: sql`now()`,
        errorCode: 'queue_unavailable',
        errorMessage: message,
      })
      .where(eq(schemaSyncs.id, id));
    throw new AppError(503, 'QUEUE_UNAVAILABLE', message);
  }
  return { id };
}

/** Newest first, each with its time and, when it failed, its reason. */
export async function listSyncs(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string,
  dataSourceId: string,
) {
  const source = await requireDataSource(
    deps.db,
    actor,
    workspaceId,
    dataSourceId,
    'datasource.manage',
  );
  await expireStale(deps, source.id);
  return deps.db
    .select({
      id: schemaSyncs.id,
      status: schemaSyncs.status,
      errorCode: schemaSyncs.errorCode,
      errorMessage: schemaSyncs.errorMessage,
      createdAt: schemaSyncs.createdAt,
      startedAt: schemaSyncs.startedAt,
      finishedAt: schemaSyncs.finishedAt,
    })
    .from(schemaSyncs)
    .where(eq(schemaSyncs.dataSourceId, source.id))
    .orderBy(desc(schemaSyncs.createdAt))
    .limit(50);
}

/** `retry`: it failed and may work later. `busy`: another worker holds it. */
export type SyncOutcome = 'succeeded' | 'failed' | 'retry' | 'busy' | 'skipped';

async function claimSync(db: Db, syncId: string, staleMs: number) {
  const claim = randomUUID();
  const [sync] = await db
    .update(schemaSyncs)
    .set({ status: 'running', claim, startedAt: sql`now()`, heartbeatAt: sql`now()` })
    .where(
      and(
        eq(schemaSyncs.id, syncId),
        or(
          eq(schemaSyncs.status, 'queued'),
          and(eq(schemaSyncs.status, 'running'), lt(schemaSyncs.heartbeatAt, olderThan(staleMs))),
        ),
      ),
    )
    .returning();
  return sync && { ...sync, claim };
}

/** Text that `jsonb` accepts. */
const storable = <T>(value: T): T =>
  JSON.parse(
    JSON.stringify(value, (_, item) =>
      typeof item === 'string' ? item.replaceAll('\0', '').toWellFormed() : item,
    ),
  );

/** Run by the worker. Access was checked when the sync was requested. */
export async function runSync(
  deps: DataDeps,
  syncId: string,
  { lastAttempt }: { lastAttempt: boolean },
): Promise<SyncOutcome> {
  const { db, limits } = deps;
  const sync = await claimSync(db, syncId, limits.syncStaleMs);
  if (!sync) {
    const [found] = await db
      .select({ status: schemaSyncs.status })
      .from(schemaSyncs)
      .where(eq(schemaSyncs.id, syncId));
    return found?.status === 'running' ? 'busy' : 'skipped';
  }
  const mine = and(eq(schemaSyncs.id, sync.id), eq(schemaSyncs.claim, sync.claim));
  const fail = async (code: string, message: string) => {
    const retry = !lastAttempt && !FINAL.has(code);
    await db
      .update(schemaSyncs)
      .set({
        status: retry ? 'queued' : 'failed',
        claim: null,
        errorCode: code,
        errorMessage: message,
        finishedAt: sql`now()`,
      })
      .where(mine);
    return retry ? ('retry' as const) : ('failed' as const);
  };

  const heartbeat = setInterval(
    () => {
      db.update(schemaSyncs)
        .set({ heartbeatAt: sql`now()` })
        .where(mine)
        .catch(() => {});
    },
    Math.max(limits.syncStaleMs / 6, 100),
  );
  let connector: Awaited<ReturnType<typeof openConnector>> | undefined;
  try {
    const [source] = await db
      .select()
      .from(dataSources)
      .where(and(eq(dataSources.id, sync.dataSourceId), isNull(dataSources.deletedAt)));
    if (!source) return await fail('data_source_removed', 'The data source was removed.');
    connector = await openConnector(deps, source);
    const objects = storable(await connector.readSchema({ timeoutMs: limits.syncTimeoutMs }));

    const stored = await db.transaction(async (tx) => {
      const [current] = await tx
        .select({ revision: dataSources.revision, deletedAt: dataSources.deletedAt })
        .from(dataSources)
        .where(eq(dataSources.id, source.id))
        .for('update');
      if (!current || current.deletedAt || current.revision !== source.revision) return false;
      const [held] = await tx.select({ id: schemaSyncs.id }).from(schemaSyncs).where(mine);
      if (!held) return false;
      const previous = await latestSnapshot(tx, source.id);
      const [snapshot] = await tx
        .insert(schemaSnapshots)
        .values({
          ...ownerColumns(source),
          objects,
          difference: compareSchemas(previous?.objects ?? [], objects),
        })
        .returning({ id: schemaSnapshots.id });
      // A table that is gone, or is now something else, must be chosen again (D4).
      const found = new Set(objects.map((o) => JSON.stringify([o.schema, o.name, o.kind])));
      const allowed = await tx
        .select()
        .from(allowedTables)
        .where(eq(allowedTables.dataSourceId, source.id));
      for (const table of allowed) {
        if (found.has(JSON.stringify([table.schema, table.name, table.kind]))) continue;
        await tx
          .delete(allowedTables)
          .where(
            and(
              eq(allowedTables.dataSourceId, source.id),
              eq(allowedTables.schema, table.schema),
              eq(allowedTables.name, table.name),
            ),
          );
      }
      await tx
        .update(schemaSyncs)
        .set({
          status: 'succeeded',
          claim: null,
          snapshotId: snapshot?.id,
          errorCode: null,
          errorMessage: null,
          finishedAt: sql`now()`,
        })
        .where(mine);
      return true;
    });
    if (stored) return 'succeeded';
    return await fail('connection_changed', 'The data source changed during the sync.');
  } catch (error) {
    const { code, message } = cleanError(error);
    return await fail(code, message);
  } finally {
    clearInterval(heartbeat);
    await connector?.close();
  }
}
