import type { AgentRunJob } from '@datapilot/contracts';
import { executeRun, type RunDeps } from '@datapilot/core';
import type { Processor } from 'bullmq';

export function agentRunProcessor(deps: RunDeps): Processor<AgentRunJob> {
  return (job) => executeRun(deps, job.data.runId);
}
