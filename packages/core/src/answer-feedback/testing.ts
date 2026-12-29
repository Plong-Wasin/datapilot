// Shared by the tests of what a reader does with an answer: a finished run, written directly.
import { agentRuns } from '@datapilot/db';
import { eq } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { startConversation } from '../conversations/index.ts';
import type { KnowledgeWorld } from '../knowledge/testing.ts';

export async function answeredRun(
  world: KnowledgeWorld,
  actor: Actor,
  more: {
    question?: string;
    answer?: string;
    used?: string[];
    status?: 'completed' | 'failed' | 'running';
  } = {},
) {
  const { run } = await startConversation(
    { db: world.db, enqueue: async () => {} },
    actor,
    world.workspaceId,
    more.question ?? 'How much were net sales?',
  );
  await world.db
    .update(agentRuns)
    .set({
      status: more.status ?? 'completed',
      answer: more.answer ?? 'root = Stack([a])\na = Text("Net sales were high.")',
      knowledgeVersionIds: more.used ?? [],
    })
    .where(eq(agentRuns.id, run.id));
  return run.id;
}
