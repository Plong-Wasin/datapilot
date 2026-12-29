import { reportInput, reportTitleInput } from '@datapilot/contracts';
import {
  deleteReport,
  getReport,
  listReports,
  refreshReport,
  renameReport,
  saveReport,
} from '@datapilot/core';
import { Elysia } from 'elysia';
import { session } from '../../auth/plugin.ts';
import type { DataRouteDeps } from '../data-sources/index.ts';

export function reportRoutes(deps: DataRouteDeps) {
  const { db, data } = deps;
  return new Elysia({
    prefix: '/api/organizations/:organizationId/workspaces/:workspaceId/reports',
  })
    .use(session(deps))
    .get('/', async ({ actorFor, params }) =>
      listReports(db, await actorFor(params.organizationId), params.workspaceId),
    )
    .post(
      '/',
      async ({ actorFor, params, body }) =>
        saveReport(db, await actorFor(params.organizationId), params.workspaceId, body),
      { body: reportInput },
    )
    .get('/:reportId', async ({ actorFor, params }) =>
      getReport(db, await actorFor(params.organizationId), params.workspaceId, params.reportId),
    )
    .patch(
      '/:reportId',
      async ({ actorFor, params, body }) =>
        renameReport(
          db,
          await actorFor(params.organizationId),
          params.workspaceId,
          params.reportId,
          body.title,
        ),
      { body: reportTitleInput },
    )
    .delete('/:reportId', async ({ actorFor, params }) => {
      const actor = await actorFor(params.organizationId);
      await deleteReport(db, actor, params.workspaceId, params.reportId);
      return { ok: true };
    })
    .post('/:reportId/refresh', async ({ actorFor, params, request }) =>
      refreshReport(
        data,
        await actorFor(params.organizationId),
        params.workspaceId,
        params.reportId,
        { signal: request.signal },
      ),
    );
}
