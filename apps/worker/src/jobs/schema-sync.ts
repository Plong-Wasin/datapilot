import type { SchemaSyncJob } from '@datapilot/contracts';
import { type DataDeps, runSync } from '@datapilot/core';
import { DelayedError, type Processor } from 'bullmq';

/** A throw makes BullMQ try again; the reason is already stored with the sync. */
export function schemaSyncProcessor(deps: DataDeps, run = runSync): Processor<SchemaSyncJob> {
  return async (job, token) => {
    const lastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    const outcome = await run(deps, job.data.syncId, { lastAttempt });
    if (outcome === 'busy') {
      // The worker that held it may be dead. Its claim must expire first, and waiting for that
      // is no attempt.
      await job.moveToDelayed(Date.now() + deps.limits.syncStaleMs, token);
      throw new DelayedError();
    }
    if (outcome === 'retry') throw new Error('schema sync: retry');
  };
}
