import type { SchemaSyncJob } from '@datapilot/contracts';
import { type DataDeps, runSync } from '@datapilot/core';
import type { Processor } from 'bullmq';

/** A throw makes BullMQ try again; the reason is already stored with the sync. */
export function schemaSyncProcessor(deps: DataDeps): Processor<SchemaSyncJob> {
  return async (job) => {
    const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    const outcome = await runSync(deps, job.data.syncId, { lastAttempt });
    if (outcome === 'retry' || outcome === 'busy') throw new Error(`schema sync: ${outcome}`);
  };
}
