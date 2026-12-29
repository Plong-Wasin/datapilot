import { afterAll, beforeAll, expect, test } from 'bun:test';
import { Redis } from 'ioredis';
import { createTestDatabase, type TestDatabase, testRedisUrl } from '../src/testing/index.ts';

// Both files run as workers of one `bun test --parallel` process, so they share its pid.
const meeting = `datapilot:test:isolation:${process.ppid}`;
let database: TestDatabase;
let redis: Redis;

/** Waits until both files reach the same step, which proves they run at the same time. */
async function meet(step: string) {
  const key = `${meeting}:${step}`;
  await redis.incr(key);
  await redis.expire(key, 60);
  const deadline = Date.now() + 30_000;
  while (Number(await redis.get(key)) < 2) {
    if (Date.now() > deadline) {
      throw new Error('The other isolation file did not run at the same time (use --parallel)');
    }
    await Bun.sleep(20);
  }
}

export function isolationSuite(mine: string) {
  beforeAll(async () => {
    redis = new Redis(testRedisUrl());
    database = await createTestDatabase();
  });

  afterAll(async () => {
    await database?.drop();
    redis?.disconnect();
  });

  test(`${mine} sees only its own rows while another file writes the same table`, async () => {
    await database.pool.query('create table shared_name (author text not null)');
    await meet('created');
    await database.pool.query('insert into shared_name values ($1)', [mine]);
    await meet('written');
    const { rows } = await database.pool.query('select author from shared_name');
    expect(rows).toEqual([{ author: mine }]);
  }, 60_000);
}
