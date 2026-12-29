import { conversationTitleInput, questionInput } from '@datapilot/contracts';
import {
  type Announcer,
  askQuestion,
  deleteConversation,
  type Enqueue,
  getConversation,
  listConversations,
  renameConversation,
  startConversation,
} from '@datapilot/core';
import { Elysia } from 'elysia';
import { type IdentityDeps, session } from '../../auth/plugin.ts';

export function conversationRoutes(
  deps: IdentityDeps & { enqueue: Enqueue; announcer: Announcer },
) {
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
    .patch(
      '/:conversationId',
      async ({ actorFor, params, body }) =>
        renameConversation(
          db,
          await actorFor(params.organizationId),
          params.workspaceId,
          params.conversationId,
          body.title,
        ),
      { body: conversationTitleInput },
    )
    .delete('/:conversationId', async ({ actorFor, params }) => {
      const actor = await actorFor(params.organizationId);
      await deleteConversation(deps, actor, params.workspaceId, params.conversationId);
      return { ok: true };
    })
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
