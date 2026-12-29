import { z } from 'zod';

export const agentRunStatus = z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']);
export type AgentRunStatus = z.infer<typeof agentRunStatus>;

export const questionInput = z.object({ question: z.string().trim().min(1).max(8000) });

export const conversationTitleInput = z.object({ title: z.string().trim().min(1).max(80) });

/**
 * One recorded step of an agent run. A new `attempt.started` replaces what an earlier attempt
 * streamed. Events never carry tool input or output: rows are read by result id (ADR 0004).
 */
export type RunEvent =
  | { type: 'attempt.started' }
  | { type: 'text.delta'; text: string }
  | { type: 'tool.started'; toolCallId: string; name: string }
  | { type: 'tool.finished'; toolCallId: string; name: string; ok: boolean }
  | { type: 'run.completed' }
  | { type: 'run.failed'; code: string; message: string }
  | { type: 'run.cancelled' };

/** `seq` is the SSE event id, to send back as `Last-Event-ID`. */
export type StoredRunEvent = { seq: number; attempt: number; event: RunEvent };

export const AGENT_RUN_QUEUE = 'agent-run';
/** The payload holds ids only. */
export type AgentRunJob = { runId: string };
/** Retries are made by the run's own attempts, not by the queue. */
export const AGENT_RUN_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: true,
} as const;
/** One job per attempt, so that asking again while one waits adds nothing. */
export const agentRunJobId = (runId: string, attempts: number) => `${runId}-${attempts}`;
