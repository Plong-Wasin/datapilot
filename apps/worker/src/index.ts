import {
  AGENT_RUN_JOB_OPTIONS,
  AGENT_RUN_QUEUE,
  agentRunJobId,
  KNOWLEDGE_DISCOVERY_QUEUE,
  SCHEMA_SYNC_QUEUE,
} from '@datapilot/contracts';
import { parseEnv } from '@datapilot/contracts/env';
import {
  createDataDeps,
  createLogger,
  createModelDeps,
  createRedisAnnouncer,
  DEFAULT_RUN_LIMITS,
  modelsForRun,
  recoverRuns,
} from '@datapilot/core';
import { createDb } from '@datapilot/db';
import { Queue } from 'bullmq';
import { agentRunProcessor, analystRunDeps } from './jobs/agent-run.ts';
import { knowledgeDiscoveryProcessor } from './jobs/knowledge-discovery.ts';
import { schemaSyncProcessor } from './jobs/schema-sync.ts';
import { createWorker } from './worker.ts';

const env = parseEnv(process.env);
const logger = createLogger({ level: env.LOG_LEVEL, fields: { service: 'worker' } });

// Each ticket that adds a job registers its worker here, with `createWorker`.
const database = createDb(env.DATABASE_URL);
const data = createDataDeps(env, database.db);
const models = createModelDeps(env, database.db);
const announcer = createRedisAnnouncer(env.REDIS_URL, { logger });
const runs = analystRunDeps(
  {
    db: database.db,
    announcer,
    logger,
    models: (actor, workspaceId) => modelsForRun(models, actor, workspaceId, 'analysis'),
    limits: DEFAULT_RUN_LIMITS,
  },
  data,
);
const runQueue = new Queue(AGENT_RUN_QUEUE, {
  connection: { url: env.REDIS_URL, enableOfflineQueue: false, maxRetriesPerRequest: 1 },
});
runQueue.on('error', (error) => logger.warn('agent run queue error', { error }));

// Picks up runs whose worker died or whose job was lost.
const recovery = setInterval(() => {
  recoverRuns({
    db: database.db,
    announcer,
    limits: runs.limits,
    enqueue: async (runId, attempts) => {
      await runQueue.add(
        AGENT_RUN_QUEUE,
        { runId },
        { ...AGENT_RUN_JOB_OPTIONS, jobId: agentRunJobId(runId, attempts) },
      );
    },
  }).catch((error) => logger.warn('run recovery failed', { error }));
}, 5000);

const workers: { close: () => Promise<void> }[] = [
  createWorker({
    queueName: AGENT_RUN_QUEUE,
    processor: agentRunProcessor(runs),
    connection: { url: env.REDIS_URL },
    logger,
    concurrency: 4,
  }),
  createWorker({
    queueName: SCHEMA_SYNC_QUEUE,
    processor: schemaSyncProcessor(data),
    connection: { url: env.REDIS_URL },
    logger,
    concurrency: 2,
  }),
  createWorker({
    queueName: KNOWLEDGE_DISCOVERY_QUEUE,
    processor: knowledgeDiscoveryProcessor({
      ...data,
      models: (actor, workspaceId) => modelsForRun(models, actor, workspaceId, 'discovery'),
    }),
    connection: { url: env.REDIS_URL },
    logger,
    concurrency: 1,
  }),
];

logger.info('worker started', { queues: workers.length });

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  logger.info('worker stopping');
  clearInterval(recovery);
  await Promise.all(workers.map((worker) => worker.close()));
  await runQueue.close();
  announcer.close();
  await database.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
