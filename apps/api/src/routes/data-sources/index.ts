import {
  allowedTablesInput,
  dataSourceInput,
  dataSourceTestInput,
  dataSourceUpdateInput,
} from '@datapilot/contracts';
import {
  connectSample,
  createDataSource,
  type DataDeps,
  deleteDataSource,
  getDataSource,
  getSchema,
  listAllowedTables,
  listDataSources,
  listSyncs,
  requestSync,
  type SyncQueue,
  sampleOffered,
  setAllowedTables,
  testConnectionSettings,
  testDataSource,
  updateDataSource,
} from '@datapilot/core';
import { Elysia } from 'elysia';
import { type IdentityDeps, session } from '../../auth/plugin.ts';

export type DataRouteDeps = IdentityDeps & { data: DataDeps; syncQueue: SyncQueue };

export function dataSourceRoutes(deps: DataRouteDeps) {
  const { db, data, syncQueue } = deps;
  return new Elysia({
    prefix: '/api/organizations/:organizationId/workspaces/:workspaceId/data-sources',
  })
    .use(session(deps))
    .get('/', async ({ actorFor, params }) =>
      listDataSources(db, await actorFor(params.organizationId), params.workspaceId),
    )
    .post(
      '/',
      async ({ actorFor, params, body }) =>
        createDataSource(data, await actorFor(params.organizationId), params.workspaceId, body),
      { body: dataSourceInput },
    )
    .post(
      '/test',
      async ({ actorFor, params, body }) =>
        testConnectionSettings(
          data,
          await actorFor(params.organizationId),
          params.workspaceId,
          body,
        ),
      { body: dataSourceTestInput },
    )
    .get('/sample', async ({ actorFor, params }) => {
      await sampleOffered(data, await actorFor(params.organizationId), params.workspaceId);
      return { offered: true };
    })
    .post('/sample', async ({ actorFor, params }) =>
      connectSample(data, syncQueue, await actorFor(params.organizationId), params.workspaceId),
    )
    .get('/:dataSourceId', async ({ actorFor, params }) =>
      getDataSource(
        db,
        await actorFor(params.organizationId),
        params.workspaceId,
        params.dataSourceId,
      ),
    )
    .patch(
      '/:dataSourceId',
      async ({ actorFor, params, body }) =>
        updateDataSource(
          data,
          await actorFor(params.organizationId),
          params.workspaceId,
          params.dataSourceId,
          body,
        ),
      { body: dataSourceUpdateInput },
    )
    .delete('/:dataSourceId', async ({ actorFor, params }) => {
      const actor = await actorFor(params.organizationId);
      await deleteDataSource(db, actor, params.workspaceId, params.dataSourceId);
      return { ok: true };
    })
    .post('/:dataSourceId/test', async ({ actorFor, params }) =>
      testDataSource(
        data,
        await actorFor(params.organizationId),
        params.workspaceId,
        params.dataSourceId,
      ),
    )
    .post('/:dataSourceId/syncs', async ({ actorFor, params }) =>
      requestSync(
        data,
        syncQueue,
        await actorFor(params.organizationId),
        params.workspaceId,
        params.dataSourceId,
      ),
    )
    .get('/:dataSourceId/syncs', async ({ actorFor, params }) =>
      listSyncs(
        data,
        await actorFor(params.organizationId),
        params.workspaceId,
        params.dataSourceId,
      ),
    )
    .get('/:dataSourceId/schema', async ({ actorFor, params }) =>
      getSchema(db, await actorFor(params.organizationId), params.workspaceId, params.dataSourceId),
    )
    .get('/:dataSourceId/allowed-tables', async ({ actorFor, params }) =>
      listAllowedTables(
        db,
        await actorFor(params.organizationId),
        params.workspaceId,
        params.dataSourceId,
      ),
    )
    .put(
      '/:dataSourceId/allowed-tables',
      async ({ actorFor, params, body }) => {
        const actor = await actorFor(params.organizationId);
        await setAllowedTables(db, actor, params.workspaceId, params.dataSourceId, body.tables);
        return { ok: true };
      },
      { body: allowedTablesInput },
    );
}
