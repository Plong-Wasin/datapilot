// The worker serves no port, so it is healthy while Redis lists it on its queue.
import { SCHEMA_SYNC_QUEUE } from '@datapilot/contracts';
import { Queue } from 'bullmq';

const url = process.env.REDIS_URL;
if (!url) process.exit(1);
const queue = new Queue(SCHEMA_SYNC_QUEUE, {
  connection: { url, enableOfflineQueue: false, maxRetriesPerRequest: 1 },
});
queue.on('error', () => process.exit(1));
await queue.waitUntilReady();
const workers = await queue.getWorkersCount();
await queue.close();
process.exit(workers > 0 ? 0 : 1);
