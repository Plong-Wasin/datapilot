import { SCHEMA_SYNC_QUEUE } from '@datapilot/contracts';
import { parseEnv } from '@datapilot/contracts/env';
import { createDataDeps, createLogger } from '@datapilot/core';
import { createDb } from '@datapilot/db';
import { schemaSyncProcessor } from './jobs/schema-sync.ts';
import { createWorker } from './worker.ts';

const env = parseEnv(process.env);
const logger = createLogger({ level: env.LOG_LEVEL, fields: { service: 'worker' } });

// Each ticket that adds a job registers its worker here, with `createWorker`.
const database = createDb(env.DATABASE_URL);
const data = createDataDeps(env, database.db);
const workers: { close: () => Promise<void> }[] = [
  createWorker({
    queueName: SCHEMA_SYNC_QUEUE,
    processor: schemaSyncProcessor(data),
    connection: { url: env.REDIS_URL },
    logger,
    concurrency: 2,
  }),
];

logger.info('worker started', { queues: workers.length });

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  logger.info('worker stopping');
  await Promise.all(workers.map((worker) => worker.close()));
  await database.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
