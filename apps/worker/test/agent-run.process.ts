// A worker process of its own, to be killed in the middle of a run. Its model hangs, or answers.
import { createFakeAdapter } from '@datapilot/ai/testing';
import { AGENT_RUN_QUEUE } from '@datapilot/contracts';
import {
  createLogger,
  createRedisAnnouncer,
  DEFAULT_RUN_LIMITS,
  type RunDeps,
} from '@datapilot/core';
import { createDb } from '@datapilot/db';
import { agentRunProcessor } from '../src/jobs/agent-run.ts';
import { createWorker } from '../src/worker.ts';

const [databaseUrl = '', redisUrl = '', prefix = '', model = 'hang'] = process.argv.slice(2);
const database = createDb(databaseUrl, { max: 3 });
const logger = createLogger({ write: () => {} });

const deps: RunDeps = {
  db: database.db,
  announcer: createRedisAnnouncer(redisUrl, { prefix }),
  logger,
  models: async () => ({
    adapter: createFakeAdapter([
      { steps: model === 'hang' ? [{ delayMs: 600_000 }] : [{ text: 'done' }] },
    ]).adapter,
    used: () => undefined,
  }),
  tools: [],
  systemPrompt: () => 'test',
  limits: { ...DEFAULT_RUN_LIMITS, leaseMs: 1000, heartbeatMs: 100 },
};

createWorker({
  queueName: AGENT_RUN_QUEUE,
  processor: agentRunProcessor(deps),
  connection: { url: redisUrl },
  logger,
  prefix,
});
