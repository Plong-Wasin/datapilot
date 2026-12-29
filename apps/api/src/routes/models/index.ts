import {
  modelChoiceInput,
  modelChoiceQuery,
  modelTestInput,
  providerConnectionInput,
  providerConnectionUpdateInput,
} from '@datapilot/contracts';
import {
  createProviderConnection,
  currentModel,
  deleteProviderConnection,
  getOrganizationModelChoice,
  getWorkspaceModelChoice,
  listProviderConnections,
  type ModelDeps,
  setModelChoice,
  testModel,
  updateProviderConnection,
} from '@datapilot/core';
import { Elysia } from 'elysia';
import type { Server } from 'elysia/universal';
import { type IdentityDeps, session } from '../../auth/plugin.ts';

export type ModelRouteDeps = IdentityDeps & { models: ModelDeps };

/** A test waits up to 20 seconds for the provider; the server's own limit is shorter. */
const patient = ({ server, request }: { server: Server | null; request: Request }) =>
  server?.timeout(request, 30);

export function modelRoutes(deps: ModelRouteDeps) {
  const { db, models } = deps;
  return new Elysia({ prefix: '/api/organizations/:organizationId' })
    .use(session(deps))
    .get('/provider-connections', async ({ actorFor, params }) =>
      listProviderConnections(models, await actorFor(params.organizationId)),
    )
    .post(
      '/provider-connections',
      async ({ actorFor, params, body }) =>
        createProviderConnection(models, await actorFor(params.organizationId), body),
      { body: providerConnectionInput },
    )
    .patch(
      '/provider-connections/:connectionId',
      async ({ actorFor, params, body }) =>
        updateProviderConnection(
          models,
          await actorFor(params.organizationId),
          params.connectionId,
          body,
        ),
      { body: providerConnectionUpdateInput },
    )
    .delete('/provider-connections/:connectionId', async ({ actorFor, params }) => {
      const actor = await actorFor(params.organizationId);
      await deleteProviderConnection(db, actor, params.connectionId);
      return { ok: true };
    })
    .post(
      '/model-test',
      async ({ actorFor, params, body }) =>
        testModel(models, await actorFor(params.organizationId), {}, body),
      { body: modelTestInput, beforeHandle: patient },
    )
    .post(
      '/workspaces/:workspaceId/model-test',
      async ({ actorFor, params, body }) => {
        const actor = await actorFor(params.organizationId);
        return testModel(models, actor, { workspaceId: params.workspaceId }, body);
      },
      { body: modelTestInput, beforeHandle: patient },
    )
    .get('/workspaces/:workspaceId/current-model', async ({ actorFor, params }) =>
      currentModel(models, await actorFor(params.organizationId), params.workspaceId),
    )
    .get('/model-choice', async ({ actorFor, params }) =>
      getOrganizationModelChoice(db, await actorFor(params.organizationId)),
    )
    .put(
      '/model-choice',
      async ({ actorFor, params, query, body }) => {
        const actor = await actorFor(params.organizationId);
        await setModelChoice(models, actor, { task: query.task }, body.entries);
        return { ok: true };
      },
      { body: modelChoiceInput, query: modelChoiceQuery },
    )
    .get('/workspaces/:workspaceId/model-choice', async ({ actorFor, params }) =>
      getWorkspaceModelChoice(models, await actorFor(params.organizationId), params.workspaceId),
    )
    .put(
      '/workspaces/:workspaceId/model-choice',
      async ({ actorFor, params, query, body }) => {
        const actor = await actorFor(params.organizationId);
        const scope = { workspaceId: params.workspaceId, task: query.task };
        await setModelChoice(models, actor, scope, body.entries);
        return { ok: true };
      },
      { body: modelChoiceInput, query: modelChoiceQuery },
    );
}
