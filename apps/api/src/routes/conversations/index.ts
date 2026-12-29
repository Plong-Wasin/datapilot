import { questionInput } from '@datapilot/contracts';
import {
  askQuestion,
  type Enqueue,
  getConversation,
  listConversations,
  startConversation,
} from '@datapilot/core';
import { Elysia } from 'elysia';
import { type IdentityDeps, session } from '../../auth/plugin.ts';

export function conversationRoutes(deps: IdentityDeps & { enqueue: Enqueue }) {
  const { db } = deps;
  return new Elysia({
    prefix: '/api/organizations/:organizationId/workspaces/:workspaceId/conversations',
  })
    .use(session(deps))
    .get('/', async ({ actorFor, params }) =>
      listConversations(db, await actorFor(params.organizationId), params.workspaceId),
    )
    .post(
      '/',
      async ({ actorFor, params, body }) =>
        startConversation(
          deps,
          await actorFor(params.organizationId),
          params.workspaceId,
          body.question,
        ),
      { body: questionInput },
    )
    .get('/:conversationId', async ({ actorFor, params }) =>
      getConversation(
        db,
        await actorFor(params.organizationId),
        params.workspaceId,
        params.conversationId,
      ),
    )
    .post(
      '/:conversationId/messages',
      async ({ actorFor, params, body }) =>
        askQuestion(
          deps,
          await actorFor(params.organizationId),
          params.workspaceId,
          params.conversationId,
          body.question,
        ),
      { body: questionInput },
    );
}
