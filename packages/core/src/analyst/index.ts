// The analyst agent: its prompt, its tools and the rule that only a checked answer goes out.
import type { RunDeps } from '../agent-runs/execute.ts';
import type { DataDeps } from '../data-sources/index.ts';
import { analystPrompt } from './prompt.ts';
import { analystTools } from './tools.ts';

export { checkAnswer } from './answer.ts';
export { MAX_FAILED_QUERIES, TOOL_VERSION } from './tools.ts';

export function createAnalyst(
  data: DataDeps,
  now: () => Date = () => new Date(),
): Pick<RunDeps, 'systemPrompt' | 'tools' | 'checkedAnswer'> {
  return {
    systemPrompt: ({ timeZone }) => analystPrompt(now(), timeZone),
    tools: analystTools(data),
    checkedAnswer: true,
  };
}
