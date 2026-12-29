import { listAudit } from '@datapilot/core';
import { Elysia } from 'elysia';
import { type IdentityDeps, session } from '../../auth/plugin.ts';

export function auditRoutes(deps: IdentityDeps) {
  const { db } = deps;
  return new Elysia({ prefix: '/api/organizations/:organizationId' })
    .use(session(deps))
    .get('/audit', async ({ actorFor, params }) =>
      listAudit(db, await actorFor(params.organizationId)),
    )
    .get('/workspaces/:workspaceId/audit', async ({ actorFor, params }) =>
      listAudit(db, await actorFor(params.organizationId), params.workspaceId),
    );
}
