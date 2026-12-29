import type { AgentRunJob } from '@datapilot/contracts';
import { createAnalyst, type DataDeps, executeRun, type RunDeps } from '@datapilot/core';
import type { Processor } from 'bullmq';

/** The runs of this worker are the analyst agent's. */
export function analystRunDeps(
  deps: Omit<RunDeps, 'tools' | 'systemPrompt' | 'checkedAnswer'>,
  data: DataDeps,
): RunDeps {
  return { ...deps, ...createAnalyst(data) };
}

export function agentRunProcessor(deps: RunDeps): Processor<AgentRunJob> {
  return (job) => executeRun(deps, job.data.runId);
}
