import {
  workspaceInput,
  workspaceMemberInput,
  workspaceMemberRoleInput,
  workspaceUpdateInput,
} from '@datapilot/contracts';
import {
  addWorkspaceMember,
  changeWorkspaceMemberRole,
  createWorkspace,
  getWorkspace,
  listCandidates,
  listWorkspaceMembers,
  listWorkspaces,
  removeWorkspaceMember,
  updateWorkspace,
} from '@datapilot/core';
import { Elysia } from 'elysia';
import { type IdentityDeps, session } from '../../auth/plugin.ts';

export function workspaceRoutes(deps: IdentityDeps) {
  const { db } = deps;
  return new Elysia({ prefix: '/api/organizations/:organizationId/workspaces' })
    .use(session(deps))
    .get('/', async ({ actorFor, params }) =>
      listWorkspaces(db, await actorFor(params.organizationId)),
    )
    .post(
      '/',
      async ({ actorFor, params, body }) =>
        createWorkspace(db, await actorFor(params.organizationId), body),
      { body: workspaceInput },
    )
    .get('/:workspaceId', async ({ actorFor, params }) =>
      getWorkspace(db, await actorFor(params.organizationId), params.workspaceId),
    )
    .patch(
      '/:workspaceId',
      async ({ actorFor, params, body }) =>
        updateWorkspace(db, await actorFor(params.organizationId), params.workspaceId, body),
      { body: workspaceUpdateInput },
    )
    .get('/:workspaceId/candidates', async ({ actorFor, params }) =>
      listCandidates(db, await actorFor(params.organizationId), params.workspaceId),
    )
    .get('/:workspaceId/members', async ({ actorFor, params }) =>
      listWorkspaceMembers(db, await actorFor(params.organizationId), params.workspaceId),
    )
    .post(
      '/:workspaceId/members',
      async ({ actorFor, params, body }) =>
        addWorkspaceMember(db, await actorFor(params.organizationId), params.workspaceId, body),
      { body: workspaceMemberInput },
    )
    .patch(
      '/:workspaceId/members/:memberId',
      async ({ actorFor, params, body }) =>
        changeWorkspaceMemberRole(
          db,
          await actorFor(params.organizationId),
          params.workspaceId,
          params.memberId,
          body.role,
        ),
      { body: workspaceMemberRoleInput },
    )
    .delete('/:workspaceId/members/:memberId', async ({ actorFor, params }) => {
      const actor = await actorFor(params.organizationId);
      await removeWorkspaceMember(db, actor, params.workspaceId, params.memberId);
      return { ok: true };
    });
}
