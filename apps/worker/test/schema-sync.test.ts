import { expect, test } from 'bun:test';
import type { DataDeps } from '@datapilot/core';
import { DelayedError, type Job } from 'bullmq';
import { schemaSyncProcessor } from '../src/jobs/schema-sync.ts';

const deps = { limits: { syncStaleMs: 60_000 } } as DataDeps;

function job() {
  const delays: number[] = [];
  const moveToDelayed = async (until: number) => {
    delays.push(until - Date.now());
  };
  const made = { data: { syncId: 'a' }, opts: { attempts: 3 }, attemptsMade: 0, moveToDelayed };
  return { delays, made: made as unknown as Job };
}

test('a sync another worker holds is looked at again once its claim can have expired', async () => {
  const { delays, made } = job();
  const processor = schemaSyncProcessor(deps, async () => 'busy');
  await expect(processor(made, 'token')).rejects.toBeInstanceOf(DelayedError);
  expect(delays[0]).toBeGreaterThan(59_000);
});

test('a sync that may work later is an attempt of the job', async () => {
  const { delays, made } = job();
  const processor = schemaSyncProcessor(deps, async () => 'retry');
  await expect(processor(made, 'token')).rejects.toThrow('retry');
  expect(delays).toEqual([]);
});
