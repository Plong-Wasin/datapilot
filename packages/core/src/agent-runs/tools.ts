import type { SeenTable } from '@datapilot/db';
import type { z } from 'zod';
import type { Actor } from '../access/access.ts';

export type ToolContext = {
  /** Read again just before this call (R3). */
  actor: Actor;
  workspaceId: string;
  conversationId: string;
  runId: string;
  /** Aborted when the run is cancelled, over a limit, or no longer this attempt's. */
  signal: AbortSignal;
  /** What the run used, for its record (R4). */
  addQueryExecution: (executionId: string) => Promise<void>;
  /** Before rows of this execution go to the model. Later runs check it again (D8). */
  addRowExecution: (executionId: string) => Promise<void>;
  /** Before the schema of these tables goes to the model. Later runs check it again (D4). */
  addSeenTables: (tables: SeenTable[]) => Promise<void>;
  /** Before the text of these versions goes to the model. Later runs check them again (K9). */
  addSeenKnowledge: (versionIds: string[]) => Promise<void>;
  /** A version the run used: read in full. */
  addKnowledgeVersion: (versionId: string) => Promise<void>;
  /** Sets the run's answer and ends the loop. For an answer that passed its check. */
  conclude: (answer: string) => void;
};

export type RunTool = {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  /** An `AppError` message reaches the model; any other failure does not. */
  run: (input: unknown, context: ToolContext) => Promise<unknown>;
  /** What the stored transcript keeps of a result, when not all of it. */
  remember?: (output: object) => object;
};
