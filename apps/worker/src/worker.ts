import type { Logger } from '@datapilot/core';
import { type ConnectionOptions, type Processor, Worker } from 'bullmq';

export type WorkerDeps = {
  queueName: string;
  processor: Processor;
  connection: ConnectionOptions;
  logger: Logger;
  prefix?: string;
  concurrency?: number;
};

/** Job payloads hold ids only, so a failed job is safe to log by id. */
export function createWorker(deps: WorkerDeps) {
  const { queueName, processor, connection, logger, prefix, concurrency = 1 } = deps;
  const worker = new Worker(queueName, processor, {
    connection,
    concurrency,
    ...(prefix ? { prefix } : {}),
  });
  worker.on('failed', (job, error) => {
    logger.error('job failed', { queue: queueName, jobId: job?.id, error });
  });
  worker.on('error', (error) => logger.warn('worker error', { queue: queueName, error }));
  return {
    worker,
    /** Takes no new job, waits for the active ones, then disconnects. */
    close: () => worker.close(),
  };
}
