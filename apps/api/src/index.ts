import {
  AGENT_RUN_JOB_OPTIONS,
  AGENT_RUN_QUEUE,
  agentRunJobId,
  HTTP_IDLE_SECONDS,
  KNOWLEDGE_DISCOVERY_JOB_OPTIONS,
  KNOWLEDGE_DISCOVERY_QUEUE,
  SCHEMA_SYNC_JOB_OPTIONS,
  SCHEMA_SYNC_QUEUE,
} from '@datapilot/contracts';
import { parseEnv } from '@datapilot/contracts/env';
import {
  createDataDeps,
  createLogger,
  createModelDeps,
  createRedisAnnouncer,
} from '@datapilot/core';
import { createDb } from '@datapilot/db';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { createApi } from './app.ts';
import { createAuth } from './auth/index.ts';

const env = parseEnv(process.env);
const logger = createLogger({ level: env.LOG_LEVEL, fields: { service: 'api' } });
const database = createDb(env.DATABASE_URL);
// Fail a command at once while disconnected, so `/health` answers instead of waiting.
const redis = new Redis(env.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
redis.on('error', (error) => logger.warn('redis connection error', { error }));

const syncs = new Queue(SCHEMA_SYNC_QUEUE, {
  connection: { url: env.REDIS_URL, enableOfflineQueue: false, maxRetriesPerRequest: 1 },
});
syncs.on('error', (error) => logger.warn('schema sync queue error', { error }));

const runQueue = new Queue(AGENT_RUN_QUEUE, {
  connection: { url: env.REDIS_URL, enableOfflineQueue: false, maxRetriesPerRequest: 1 },
});
runQueue.on('error', (error) => logger.warn('agent run queue error', { error }));
const announcer = createRedisAnnouncer(env.REDIS_URL, { logger });

const discoveries = new Queue(KNOWLEDGE_DISCOVERY_QUEUE, {
  connection: { url: env.REDIS_URL, enableOfflineQueue: false, maxRetriesPerRequest: 1 },
});
discoveries.on('error', (error) => logger.warn('knowledge discovery queue error', { error }));

const auth = createAuth({
  db: database.db,
  secret: env.BETTER_AUTH_SECRET,
  appUrl: env.APP_URL,
  production: env.NODE_ENV === 'production',
  trustedProxies: env.TRUSTED_PROXIES,
  logger,
});

const app = createApi({
  logger,
  db: database.db,
  data: createDataDeps(env, database.db),
  models: createModelDeps(env, database.db),
  syncQueue: {
    enqueue: async (syncId) => {
      await syncs.add(SCHEMA_SYNC_QUEUE, { syncId }, SCHEMA_SYNC_JOB_OPTIONS);
    },
  },
  discoveryQueue: {
    enqueue: async (discoveryId) => {
      await discoveries.add(
        KNOWLEDGE_DISCOVERY_QUEUE,
        { discoveryId },
        { ...KNOWLEDGE_DISCOVERY_JOB_OPTIONS, jobId: discoveryId },
      );
    },
  },
  runs: {
    announcer,
    enqueue: async (runId, attempts) => {
      await runQueue.add(
        AGENT_RUN_QUEUE,
        { runId },
        { ...AGENT_RUN_JOB_OPTIONS, jobId: agentRunJobId(runId, attempts) },
      );
    },
  },
  auth,
  appUrl: env.APP_URL,
  behindProxy: env.TRUSTED_PROXIES.length > 0,
  checkDatabase: database.ping,
  checkRedis: async () => {
    await redis.ping();
  },
}).listen({
  hostname: env.API_HOST,
  port: env.API_PORT,
  // A query answers nothing until it ends, so an idle connection must outlast the longest one.
  idleTimeout: HTTP_IDLE_SECONDS,
});

logger.info('api listening', { host: env.API_HOST, port: env.API_PORT });

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  logger.info('api stopping');
  await app.stop(true);
  await syncs.close();
  await discoveries.close();
  await runQueue.close();
  announcer.close();
  redis.disconnect();
  await database.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
