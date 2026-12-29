import { z } from 'zod';
import type { Actor } from '../access/access.ts';

export type ToolContext = {
  /** Read again just before this call (R3). */
  actor: Actor;
  workspaceId: string;
  /** Aborted when the run is cancelled, over a limit, or no longer this attempt's. */
  signal: AbortSignal;
  /** What the run used, for its record (R4). */
  addQueryExecution: (executionId: string) => Promise<void>;
  addKnowledgeVersion: (versionId: string) => Promise<void>;
};

export type RunTool = {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  /** An `AppError` message reaches the model; any other failure does not. */
  run: (input: unknown, context: ToolContext) => Promise<unknown>;
};

export const currentTimeTool: RunTool = {
  name: 'current_time',
  description: 'The current date and time in UTC.',
  inputSchema: z.object({}),
  run: async () => ({ now: new Date().toISOString() }),
};
