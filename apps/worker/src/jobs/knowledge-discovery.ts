import type { KnowledgeDiscoveryJob } from '@datapilot/contracts';
import { DEFAULT_DISCOVERY_LIMITS, type DiscoveryDeps, runDiscovery } from '@datapilot/core';
import { DelayedError, type Processor } from 'bullmq';

/** How it ended is stored with the discovery. */
export function knowledgeDiscoveryProcessor(
  deps: DiscoveryDeps,
  run = runDiscovery,
): Processor<KnowledgeDiscoveryJob> {
  return async (job, token) => {
    if ((await run(deps, job.data.discoveryId)) !== 'busy') return;
    // The worker that held it may be dead. Its claim must expire first.
    const staleMs = deps.discoveryLimits?.staleMs ?? DEFAULT_DISCOVERY_LIMITS.staleMs;
    await job.moveToDelayed(Date.now() + staleMs, token);
    throw new DelayedError();
  };
}
