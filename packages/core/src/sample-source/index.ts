// The bundled sample shop, connected in one step. It is an ordinary data source: everything here
// goes through the functions a person's own clicks reach, with their permission checks and audit.
import type { DataSourceInput } from '@datapilot/contracts';
import type { Actor } from '../access/access.ts';
import { notFound } from '../access/errors.ts';
import { requireWorkspace } from '../access/load.ts';
import {
  createDataSource,
  type DataDeps,
  getSchema,
  setAllowedTables,
  testDataSource,
} from '../data-sources/index.ts';
import { listSyncs, requestSync, type SyncQueue } from '../schema-sync/index.ts';

// Nobody watches a button for longer than this: the setup screen takes over.
const TEST_TIMEOUT_MS = 4000;
const TOTAL_WAIT_MS = 8000;
const SYNC_POLL_MS = 200;

const TLS = { disable: 'off', require: 'unverified' } as const;

function settings(sample: string): DataSourceInput {
  const url = new URL(sample);
  return {
    name: 'Sample shop',
    type: 'postgresql',
    host: url.hostname.replace(/^\[(.*)\]$/, '$1'),
    port: Number(url.port || 5432),
    database: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    tls: TLS[url.searchParams.get('sslmode') as keyof typeof TLS] ?? 'verify',
    // The data is made up, so its rows may reach a model provider. The screen says so.
    modelSharing: 'schema_and_results',
  };
}

/** Refuses someone who may not connect one, and answers 404 when there is no sample. */
export async function sampleOffered(deps: DataDeps, actor: Actor, workspaceId: string) {
  await requireWorkspace(deps.db, actor, workspaceId, 'datasource.manage');
  if (!deps.sample) throw notFound();
  return deps.sample;
}

/**
 * Saves, tests and syncs the sample and allows its tables. `ready` is false when a step did not
 * finish; the data source stays, and its setup shows why and carries on.
 */
export async function connectSample(
  deps: DataDeps,
  queue: SyncQueue,
  actor: Actor,
  workspaceId: string,
) {
  const deadline = Date.now() + TOTAL_WAIT_MS;
  const sample = await sampleOffered(deps, actor, workspaceId);
  const { id } = await createDataSource(deps, actor, workspaceId, settings(sample), {
    sample: true,
  });
  const quick = { ...deps, limits: { ...deps.limits, testTimeoutMs: TEST_TIMEOUT_MS } };
  const tested = await testDataSource(quick, actor, workspaceId, id);
  if (!tested.ok || tested.canWrite) return { id, ready: false };

  await requestSync(deps, queue, actor, workspaceId, id);
  let status = 'queued';
  while (['queued', 'running'].includes(status) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, SYNC_POLL_MS));
    status = (await listSyncs(deps, actor, workspaceId, id))[0]?.status ?? 'failed';
  }
  if (status !== 'succeeded') return { id, ready: false };

  const schema = await getSchema(deps.db, actor, workspaceId, id);
  const tables = (schema?.tables ?? []).filter(
    (table) => table.kind === 'table' || table.kind === 'view',
  );
  await setAllowedTables(deps.db, actor, workspaceId, id, tables);
  return { id, ready: true };
}
