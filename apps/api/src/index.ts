import { parseEnv } from '@datapilot/contracts/env';
import { createLogger } from '@datapilot/core';
import { createDb } from '@datapilot/db';
import { Redis } from 'ioredis';
import { createApp } from './app.ts';

const env = parseEnv(process.env);
const logger = createLogger({ level: env.LOG_LEVEL, fields: { service: 'api' } });
const database = createDb(env.DATABASE_URL);
// Fail a command at once while disconnected, so `/health` answers instead of waiting.
const redis = new Redis(env.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
redis.on('error', (error) => logger.warn('redis connection error', { error }));

const app = createApp({
  logger,
  checkDatabase: database.ping,
  checkRedis: async () => {
    await redis.ping();
  },
}).listen({ hostname: env.API_HOST, port: env.API_PORT });

logger.info('api listening', { host: env.API_HOST, port: env.API_PORT });

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  logger.info('api stopping');
  await app.stop();
  redis.disconnect();
  await database.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
