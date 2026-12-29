import { conversationSetup, type ModelDeps } from '@datapilot/core';
import { Elysia } from 'elysia';
import { type IdentityDeps, session } from '../../auth/plugin.ts';

export function exampleQuestionRoutes(deps: IdentityDeps & { models: ModelDeps }) {
  return new Elysia({
    prefix: '/api/organizations/:organizationId/workspaces/:workspaceId/example-questions',
  })
    .use(session(deps))
    .get('/', async ({ actorFor, params }) =>
      conversationSetup(deps.models, await actorFor(params.organizationId), params.workspaceId),
    );
}
