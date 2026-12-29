import { parseEnv } from '@datapilot/contracts/env';
import { createLogger } from '@datapilot/core';
import { createDb } from '@datapilot/db';
import { Redis } from 'ioredis';
import { createApi } from './app.ts';
import { createAuth } from './auth/index.ts';

const env = parseEnv(process.env);
const logger = createLogger({ level: env.LOG_LEVEL, fields: { service: 'api' } });
const database = createDb(env.DATABASE_URL);
// Fail a command at once while disconnected, so `/health` answers instead of waiting.
const redis = new Redis(env.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
redis.on('error', (error) => logger.warn('redis connection error', { error }));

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
  auth,
  appUrl: env.APP_URL,
  behindProxy: env.TRUSTED_PROXIES.length > 0,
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
