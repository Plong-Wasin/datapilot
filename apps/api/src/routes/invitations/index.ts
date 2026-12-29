import { acceptInvitationInput, invitationInput } from '@datapilot/contracts';
import {
  acceptInvitation,
  createInvitation,
  listInvitations,
  revokeInvitation,
} from '@datapilot/core';
import { Elysia } from 'elysia';
import { type IdentityDeps, session } from '../../auth/plugin.ts';

export function invitationRoutes(deps: IdentityDeps) {
  const { db, appUrl } = deps;
  return new Elysia({ prefix: '/api' })
    .use(session(deps))
    .get('/organizations/:organizationId/invitations', async ({ actorFor, params }) =>
      listInvitations(db, await actorFor(params.organizationId)),
    )
    .post(
      '/organizations/:organizationId/invitations',
      async ({ actorFor, params, body }) => {
        const actor = await actorFor(params.organizationId);
        const { invitation, token } = await createInvitation(db, actor, body);
        // In the fragment, so the token reaches no server log. With no mail provider the link is
        // the credential: `delivery` tells the screen to say so to the inviter.
        const link = `${new URL(appUrl).origin}/invitations/accept#token=${token}`;
        return { invitation, link, delivery: 'link' as const };
      },
      { body: invitationInput },
    )
    .delete(
      '/organizations/:organizationId/invitations/:invitationId',
      async ({ actorFor, params }) => {
        await revokeInvitation(db, await actorFor(params.organizationId), params.invitationId);
        return { ok: true };
      },
    )
    .post('/invitations/accept', ({ userId, body }) => acceptInvitation(db, userId, body.token), {
      body: acceptInvitationInput,
    });
}
