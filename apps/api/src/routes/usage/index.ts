import { usagePriceInput, usagePriceKey, usageQuery } from '@datapilot/contracts';
import { getUsage, removeUsagePrice, setUsagePrice } from '@datapilot/core';
import { Elysia } from 'elysia';
import { type IdentityDeps, session } from '../../auth/plugin.ts';

export function usageRoutes(deps: IdentityDeps) {
  const { db } = deps;
  return new Elysia({ prefix: '/api/organizations/:organizationId' })
    .use(session(deps))
    .get(
      '/usage',
      async ({ actorFor, params, query }) =>
        getUsage(db, await actorFor(params.organizationId), { month: query.month }),
      { query: usageQuery },
    )
    .get(
      '/workspaces/:workspaceId/usage',
      async ({ actorFor, params, query }) => {
        const actor = await actorFor(params.organizationId);
        return getUsage(db, actor, { workspaceId: params.workspaceId, month: query.month });
      },
      { query: usageQuery },
    )
    .put(
      '/usage/prices',
      async ({ actorFor, params, body }) => {
        await setUsagePrice(db, await actorFor(params.organizationId), body);
        return { ok: true };
      },
      { body: usagePriceInput },
    )
    .delete(
      '/usage/prices',
      async ({ actorFor, params, body }) => {
        await removeUsagePrice(db, await actorFor(params.organizationId), body);
        return { ok: true };
      },
      { body: usagePriceKey },
    );
}
