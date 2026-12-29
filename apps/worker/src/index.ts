import { parseEnv } from '@datapilot/contracts/env';
import { createLogger } from '@datapilot/core';

const env = parseEnv(process.env);
const logger = createLogger({ level: env.LOG_LEVEL, fields: { service: 'worker' } });

// Each ticket that adds a job registers its worker here, with `createWorker`.
const workers: { close: () => Promise<void> }[] = [];

// Keeps the process alive while no queue is registered yet.
const alive = setInterval(() => {}, 60_000);
logger.info('worker started', { queues: workers.length });

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  logger.info('worker stopping');
  clearInterval(alive);
  await Promise.all(workers.map((worker) => worker.close()));
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
