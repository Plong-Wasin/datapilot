import { discoveryStartInput } from '@datapilot/contracts';
import {
  cancelDiscovery,
  type DiscoveryDeps,
  type DiscoveryQueue,
  estimateDiscovery,
  listDiscoveries,
  type ModelDeps,
  modelsForRun,
  requestDiscovery,
} from '@datapilot/core';
import { Elysia } from 'elysia';
import { session } from '../../auth/plugin.ts';
import type { DataRouteDeps } from '../data-sources/index.ts';

export type DiscoveryRouteDeps = DataRouteDeps & {
  models: ModelDeps;
  discoveryQueue: DiscoveryQueue;
};

export function knowledgeDiscoveryRoutes(deps: DiscoveryRouteDeps) {
  const discovery: DiscoveryDeps = {
    ...deps.data,
    models: (actor, workspaceId) => modelsForRun(deps.models, actor, workspaceId, 'discovery'),
  };
  return new Elysia({
    prefix:
      '/api/organizations/:organizationId/workspaces/:workspaceId/data-sources/:dataSourceId/discoveries',
  })
    .use(session(deps))
    .get('/', async ({ actorFor, params }) =>
      listDiscoveries(
        discovery,
        await actorFor(params.organizationId),
        params.workspaceId,
        params.dataSourceId,
      ),
    )
    .post(
      '/',
      async ({ actorFor, params, body }) =>
        requestDiscovery(
          discovery,
          deps.discoveryQueue,
          await actorFor(params.organizationId),
          params.workspaceId,
          params.dataSourceId,
          body?.language,
        ),
      // Optional: without a body the proposals are in English.
      { body: discoveryStartInput.optional() },
    )
    .get('/estimate', async ({ actorFor, params }) =>
      estimateDiscovery(
        discovery,
        await actorFor(params.organizationId),
        params.workspaceId,
        params.dataSourceId,
      ),
    )
    .post('/:discoveryId/cancel', async ({ actorFor, params }) => {
      const actor = await actorFor(params.organizationId);
      await cancelDiscovery(
        discovery,
        actor,
        params.workspaceId,
        params.dataSourceId,
        params.discoveryId,
      );
      return { ok: true };
    });
}
