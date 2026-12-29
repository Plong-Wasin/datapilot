import { expect, test } from 'bun:test';
import type { DiscoveryDeps } from '@datapilot/core';
import { DelayedError, type Job } from 'bullmq';
import { knowledgeDiscoveryProcessor } from '../src/jobs/knowledge-discovery.ts';

test('a discovery another worker holds is looked at again once its claim can have expired', async () => {
  const delays: number[] = [];
  const job = {
    data: { discoveryId: 'a' },
    moveToDelayed: async (until: number) => {
      delays.push(until - Date.now());
    },
  } as unknown as Job;
  const processor = knowledgeDiscoveryProcessor({} as DiscoveryDeps, async () => 'busy');
  await expect(processor(job, 'token')).rejects.toBeInstanceOf(DelayedError);
  expect(delays[0]).toBeGreaterThan(59_000);
});
