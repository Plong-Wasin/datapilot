// Shared by the discovery tests: a discovery requested and run as the API and the worker would.

import type { Actor } from '../access/access.ts';
import type { DataDeps } from '../data-sources/index.ts';
import { AppError } from '../errors.ts';
import type { listKnowledge } from '../knowledge/index.ts';
import { listDiscoveries, requestDiscovery, runDiscovery } from './index.ts';

export async function discover(
  data: DataDeps,
  actor: Actor,
  workspaceId: string,
  dataSourceId: string,
) {
  const deps = {
    ...data,
    models: async () => {
      throw new AppError(409, 'NO_MODEL', 'No model is chosen.');
    },
  };
  const queue = { enqueue: async () => {} };
  const { id } = await requestDiscovery(deps, queue, actor, workspaceId, dataSourceId);
  await runDiscovery(deps, id);
  const all = await listDiscoveries(deps, actor, workspaceId, dataSourceId);
  return all.find((each) => each.id === id);
}

export const inferredRelationshipTitles = (items: Awaited<ReturnType<typeof listKnowledge>>) =>
  items
    .filter((item) => item.type === 'relationship')
    .map((item) => item.title)
    .sort();
