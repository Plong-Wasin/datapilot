import { answerFeedbackInput } from '@datapilot/contracts';
import {
  closeAnswerFeedback,
  getAnswerFeedback, 
  listAnswerFeedback,
  saveAnswerFeedback,
} from '@datapilot/core';
import { Elysia } from 'elysia';
import { type IdentityDeps, session } from '../../auth/plugin.ts';

export function answerFeedbackRoutes(deps: IdentityDeps) {
  const { db } = deps;
  return new Elysia({ prefix: '/api/organizations/:organizationId/workspaces/:workspaceId' })
    .use(session(deps))
    .get('/answer-feedback', async ({ actorFor, params }) =>
      listAnswerFeedback(db, await actorFor(params.organizationId), params.workspaceId),
    )
    .post('/answer-feedback/:feedbackId/done', async ({ actorFor, params }) => {
      const { organizationId, workspaceId, feedbackId } = params;
      return closeAnswerFeedback(db, await actorFor(organizationId), workspaceId, feedbackId);
    })
    .get('/runs/:runId/feedback', async ({ actorFor, params }) => {
      const { organizationId, workspaceId, runId } = params;
      return getAnswerFeedback(db, await actorFor(organizationId), workspaceId, runId);
    })
    .put(
      '/runs/:runId/feedback',
      async ({ actorFor, params, body }) => {
        const { organizationId, workspaceId, runId } = params;
        const actor = await actorFor(organizationId);
        return saveAnswerFeedback(db, actor, workspaceId, runId, body);
      },
      { body: answerFeedbackInput },
    );
}
