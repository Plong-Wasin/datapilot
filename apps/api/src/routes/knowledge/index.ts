import {
  knowledgeApproveInput,
  knowledgeConfirmAllInput,
  knowledgeConfirmInput,
  knowledgeItemInput,
  knowledgeListInput,
  knowledgeRejectInput,
  knowledgeRestoreInput,
  knowledgeVersionInput,
} from '@datapilot/contracts';
import {
  approveKnowledgeVersion,
  confirmDataSourceKnowledge,
  confirmKnowledge,
  createKnowledge,
  deleteKnowledge,
  deprecateKnowledge,
  findKnowledgeConflicts,
  getAnswerKnowledge,
  getKnowledge,
  getKnowledgeVersion,
  keepExample,
  listKnowledge,
  reactivateKnowledge,
  rejectKnowledgeVersion,
  restoreKnowledgeVersion,
  saveKnowledgeVersion,
  submitKnowledgeVersion,
} from '@datapilot/core';
import { Elysia } from 'elysia';
import { session } from '../../auth/plugin.ts';
import type { DataRouteDeps } from '../data-sources/index.ts';

type Params = { organizationId: string; workspaceId?: string };

/** The same routes for the organization's knowledge and for a workspace's. */
// Generic, so that the client gets the routes' types: a plain `string` prefix loses them.
function scoped<const Prefix extends string>(deps: DataRouteDeps, prefix: Prefix) {
  const { db, data } = deps;
  const item = '/:itemId';
  const version = `${item}/versions/:versionId`;
  return new Elysia({ prefix })
    .use(session(deps))
    .get(
      '/',
      async ({ actorFor, params, query }) => {
        const { organizationId, workspaceId } = params as Params;
        return listKnowledge(db, await actorFor(organizationId), workspaceId, query);
      },
      { query: knowledgeListInput },
    )
    .post(
      '/',
      async ({ actorFor, params, body }) => {
        const { organizationId, workspaceId } = params as Params;
        return createKnowledge(data, await actorFor(organizationId), workspaceId, body);
      },
      { body: knowledgeItemInput },
    )
    .get(item, async ({ actorFor, params }) => {
      const { organizationId, workspaceId, itemId } = params as Params & { itemId: string };
      return getKnowledge(db, await actorFor(organizationId), workspaceId, itemId);
    })
    .delete(item, async ({ actorFor, params }) => {
      const { organizationId, workspaceId, itemId } = params as Params & { itemId: string };
      await deleteKnowledge(db, await actorFor(organizationId), workspaceId, itemId);
      return { ok: true };
    })
    .post(
      `${item}/versions`,
      async ({ actorFor, params, body }) => {
        const { organizationId, workspaceId, itemId } = params as Params & { itemId: string };
        const actor = await actorFor(organizationId);
        return saveKnowledgeVersion(data, actor, workspaceId, itemId, body);
      },
      { body: knowledgeVersionInput },
    )
    .post(`${version}/submit`, async ({ actorFor, params }) => {
      const { organizationId, workspaceId, itemId, versionId } = params as VersionParams;
      const actor = await actorFor(organizationId);
      return submitKnowledgeVersion(db, actor, workspaceId, itemId, versionId);
    })
    .post(
      `${version}/approve`,
      async ({ actorFor, params, body }) => {
        const { organizationId, workspaceId, itemId, versionId } = params as VersionParams;
        const actor = await actorFor(organizationId);
        return approveKnowledgeVersion(data, actor, workspaceId, itemId, versionId, body);
      },
      { body: knowledgeApproveInput },
    )
    .post(
      `${version}/reject`,
      async ({ actorFor, params, body }) => {
        const { organizationId, workspaceId, itemId, versionId } = params as VersionParams;
        const actor = await actorFor(organizationId);
        return rejectKnowledgeVersion(db, actor, workspaceId, itemId, versionId, body);
      },
      { body: knowledgeRejectInput },
    )
    .post(
      `${version}/restore`,
      async ({ actorFor, params, body }) => {
        const { organizationId, workspaceId, itemId, versionId } = params as VersionParams;
        const actor = await actorFor(organizationId);
        return restoreKnowledgeVersion(data, actor, workspaceId, itemId, versionId, body);
      },
      { body: knowledgeRestoreInput },
    )
    .post(
      `${item}/confirm`,
      async ({ actorFor, params, body }) => {
        const { organizationId, workspaceId, itemId } = params as Params & { itemId: string };
        const actor = await actorFor(organizationId);
        return confirmKnowledge(db, actor, workspaceId, itemId, body);
      },
      { body: knowledgeConfirmInput },
    )
    .post(`${item}/deprecate`, async ({ actorFor, params }) => {
      const { organizationId, workspaceId, itemId } = params as Params & { itemId: string };
      await deprecateKnowledge(db, await actorFor(organizationId), workspaceId, itemId);
      return { ok: true };
    })
    .post(`${item}/reactivate`, async ({ actorFor, params }) => {
      const { organizationId, workspaceId, itemId } = params as Params & { itemId: string };
      await reactivateKnowledge(db, await actorFor(organizationId), workspaceId, itemId);
      return { ok: true };
    });
}

type VersionParams = Params & { itemId: string; versionId: string };

export function knowledgeRoutes(deps: DataRouteDeps) {
  const { db, data } = deps;
  return new Elysia()
    .use(session(deps))
    .get(
      '/api/organizations/:organizationId/workspaces/:workspaceId/knowledge/conflicts',
      async ({ actorFor, params }) => {
        const { organizationId, workspaceId } = params;
        return findKnowledgeConflicts(data, await actorFor(organizationId), workspaceId);
      },
    )
    .get(
      '/api/organizations/:organizationId/workspaces/:workspaceId/knowledge/versions/:versionId',
      async ({ actorFor, params }) => {
        const { organizationId, workspaceId, versionId } = params;
        const actor = await actorFor(organizationId);
        return getKnowledgeVersion(db, actor, workspaceId, versionId);
      },
    )
    .get(
      '/api/organizations/:organizationId/workspaces/:workspaceId/runs/:runId/knowledge',
      async ({ actorFor, params }) => {
        const { organizationId, workspaceId, runId } = params;
        return getAnswerKnowledge(db, await actorFor(organizationId), workspaceId, runId);
      },
    )
    .post(
      '/api/organizations/:organizationId/workspaces/:workspaceId/runs/:runId/examples',
      async ({ actorFor, body, params }) => {
        const { organizationId, workspaceId, runId } = params;
        return keepExample(data, await actorFor(organizationId), workspaceId, runId, body);
      },
      { body: knowledgeItemInput },
    )
    .post(
      '/api/organizations/:organizationId/workspaces/:workspaceId/data-sources/:dataSourceId/knowledge/confirm',
      async ({ actorFor, body, params }) => {
        const { organizationId, workspaceId, dataSourceId } = params;
        const actor = await actorFor(organizationId);
        return confirmDataSourceKnowledge(db, actor, workspaceId, dataSourceId, body);
      },
      { body: knowledgeConfirmAllInput },
    )
    .use(scoped(deps, '/api/organizations/:organizationId/knowledge'))
    .use(scoped(deps, '/api/organizations/:organizationId/workspaces/:workspaceId/knowledge'));
}
