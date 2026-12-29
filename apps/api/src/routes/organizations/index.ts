import { memberRoleInput, organizationInput } from '@datapilot/contracts';
import {
  changeMemberRole,
  createOrganization,
  deleteOrganization,
  getMembership,
  getOrganization,
  listMembers,
  listOrganizations,
  removeMember,
  renameOrganization,
} from '@datapilot/core';
import { Elysia } from 'elysia';
import { type IdentityDeps, session } from '../../auth/plugin.ts';

export function organizationRoutes(deps: IdentityDeps) {
  const { db } = deps;
  return new Elysia({ prefix: '/api/organizations' })
    .use(session(deps))
    .get('/', ({ userId }) => listOrganizations(db, userId))
    .post('/', ({ userId, body }) => createOrganization(db, userId, body), {
      body: organizationInput,
    })
    .get('/:organizationId', async ({ actorFor, params }) =>
      getOrganization(db, await actorFor(params.organizationId)),
    )
    .get('/:organizationId/me', async ({ actorFor, params }) =>
      getMembership(db, await actorFor(params.organizationId)),
    )
    .patch(
      '/:organizationId',
      async ({ actorFor, params, body }) =>
        renameOrganization(db, await actorFor(params.organizationId), body),
      { body: organizationInput },
    )
    .delete('/:organizationId', async ({ actorFor, params }) => {
      await deleteOrganization(db, await actorFor(params.organizationId));
      return { ok: true };
    })
    .get('/:organizationId/members', async ({ actorFor, params }) =>
      listMembers(db, await actorFor(params.organizationId)),
    )
    .patch(
      '/:organizationId/members/:memberId',
      async ({ actorFor, params, body }) =>
        changeMemberRole(db, await actorFor(params.organizationId), params.memberId, body.role),
      { body: memberRoleInput },
    )
    .delete('/:organizationId/members/:memberId', async ({ actorFor, params }) => {
      await removeMember(db, await actorFor(params.organizationId), params.memberId);
      return { ok: true };
    });
}
