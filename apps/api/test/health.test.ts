import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createLogger } from '@datapilot/core';
import { createTestDatabase, type TestDatabase, testRedisUrl } from '@datapilot/db/testing';
import { treaty } from '@elysiajs/eden';
import { Redis } from 'ioredis';
import { type AppDeps, createApp } from '../src/app.ts';

let database: TestDatabase;
let redis: Redis;

beforeAll(async () => {
  database = await createTestDatabase();
  redis = new Redis(testRedisUrl());
});

afterAll(async () => {
  await database?.drop();
  redis?.disconnect();
});

const deps = (overrides: Partial<AppDeps> = {}): AppDeps => ({
  logger: createLogger({ write: () => {} }),
  checkDatabase: () => database.ping(),
  checkRedis: async () => {
    await redis.ping();
  },
  ...overrides,
});

describe('GET /health', () => {
  test('returns 200 and reports database and Redis state', async () => {
    const { data, status } = await treaty(createApp(deps())).health.get();
    expect(status).toBe(200);
    expect(data).toEqual({ status: 'ok', database: 'up', redis: 'up' });
  });

  test('returns 503 and names the service that is down or silent', async () => {
    const app = createApp(
      deps({
        checkDatabase: () => Promise.reject(new Error('refused')),
        checkRedis: () => new Promise<void>(() => {}),
        healthTimeoutMs: 50,
      }),
    );
    const response = await app.handle(new Request('http://api/health'));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ status: 'degraded', database: 'down', redis: 'down' });
  });
});
