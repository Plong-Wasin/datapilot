import { queryInput, resultPageInput } from '@datapilot/contracts';
import { executeQuery, listExecutions, readResult } from '@datapilot/core';
import { Elysia } from 'elysia';
import { session } from '../../auth/plugin.ts';
import type { DataRouteDeps } from '../data-sources/index.ts';

export function queryRoutes(deps: DataRouteDeps) {
  const { db, data } = deps;
  return new Elysia({ prefix: '/api/organizations/:organizationId/workspaces/:workspaceId' })
    .use(session(deps))
    .post(
      '/data-sources/:dataSourceId/queries',
      async ({ actorFor, params, body, request }) =>
        executeQuery(
          data,
          await actorFor(params.organizationId),
          params.workspaceId,
          params.dataSourceId,
          body.sql,
          { signal: request.signal },
        ),
      { body: queryInput },
    )
    .get('/data-sources/:dataSourceId/queries', async ({ actorFor, params }) =>
      listExecutions(
        data,
        await actorFor(params.organizationId),
        params.workspaceId,
        params.dataSourceId,
      ),
    )
    .get(
      '/query-results/:resultId',
      async ({ actorFor, params, query }) =>
        readResult(
          db,
          await actorFor(params.organizationId),
          params.workspaceId,
          params.resultId,
          query,
        ),
      { query: resultPageInput },
    );
}
