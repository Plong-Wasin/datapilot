import { expect, test } from 'bun:test';
import { createLogger } from '@datapilot/core';
import { testRedisUrl, unique } from '@datapilot/db/testing';
import { Queue } from 'bullmq';
import { createWorker } from '../src/worker.ts';

test('closing a worker waits for the active job to finish', async () => {
  const prefix = unique('datapilot-test');
  const connection = { url: testRedisUrl() };
  const queue = new Queue('slow', { connection, prefix });
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let finished = false;

  const { close } = createWorker({
    queueName: 'slow',
    connection,
    prefix,
    logger: createLogger({ write: () => {} }),
    processor: async () => {
      started.resolve();
      await release.promise;
      finished = true;
    },
  });
  try {
    await queue.add('one', {});
    await started.promise;
    let closed = false;
    const closing = close().then(() => {
      closed = true;
    });
    await Bun.sleep(100);
    expect(closed).toBe(false);
    release.resolve();
    await closing;
    expect(finished).toBe(true);
  } finally {
    release.resolve();
    await queue.obliterate({ force: true });
    await queue.close();
  }
});
