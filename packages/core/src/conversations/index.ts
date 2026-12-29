import { agentRuns, conversations } from '@datapilot/db';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { notFound, parseId } from '../access/errors.ts';
import { type Db, requireWorkspace } from '../access/load.ts';
import type { Announcer } from '../agent-runs/announce.ts';
import { runDetails } from '../agent-runs/index.ts';
import type { Enqueue } from '../agent-runs/recover.ts';
import { cleanText, endRun } from '../agent-runs/store.ts';
import { AppError } from '../errors.ts';

export type ConversationDeps = { db: Db; enqueue: Enqueue };

const TITLE_LENGTH = 80;

const summary = ({ id, title, createdAt, updatedAt }: typeof conversations.$inferSelect) => ({
  id,
  title,
  createdAt,
  updatedAt,
});

/** A conversation of the actor's own. Another member's answers 404, whatever their role. */
async function requireConversation(db: Db, actor: Actor, workspaceId: string, id: string) {
  const workspace = await requireWorkspace(db, actor, workspaceId, 'query.run');
  const [found] = await db
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.id, parseId(id)),
        eq(conversations.organizationId, actor.organizationId),
        eq(conversations.workspaceId, workspace.id),
        eq(conversations.authorUserId, actor.userId),
      ),
    );
  if (!found) throw notFound();
  return found;
}

/** A job that cannot be queued now is queued later by `recoverRuns`. */
const enqueueLater = (deps: ConversationDeps, runId: string) =>
  deps.enqueue(runId, 0).catch(() => {});

export async function startConversation(
  deps: ConversationDeps,
  actor: Actor,
  workspaceId: string,
  question: string,
) {
  const workspace = await requireWorkspace(deps.db, actor, workspaceId, 'query.run');
  const text = cleanText(question);
  const owner = {
    organizationId: actor.organizationId,
    workspaceId: workspace.id,
    authorUserId: actor.userId,
  };
  const created = await deps.db.transaction(async (tx) => {
    const [conversation] = await tx
      .insert(conversations)
      .values({ ...owner, title: cleanText(text.slice(0, TITLE_LENGTH)) })
      .returning();
    if (!conversation) throw new Error('conversation not inserted');
    const [run] = await tx
      .insert(agentRuns)
      .values({ ...owner, conversationId: conversation.id, question: text })
      .returning();
    if (!run) throw new Error('agent run not inserted');
    return { conversation, run };
  });
  await enqueueLater(deps, created.run.id);
  return { conversation: summary(created.conversation), run: runDetails(created.run) };
}

export async function askQuestion(
  deps: ConversationDeps,
  actor: Actor,
  workspaceId: string,
  conversationId: string,
  question: string,
) {
  const conversation = await requireConversation(deps.db, actor, workspaceId, conversationId);
  const { id, organizationId, authorUserId } = conversation;
  // The unique index allows one active run per conversation, also when two requests race.
  const [run] = await deps.db
    .insert(agentRuns)
    .values({
      organizationId,
      workspaceId: conversation.workspaceId,
      authorUserId,
      conversationId: id,
      question: cleanText(question),
    })
    .onConflictDoNothing({
      target: agentRuns.conversationId,
      where: sql`status in ('queued', 'running')`,
    })
    .returning();
  if (!run) {
    throw new AppError(
      409,
      'RUN_ACTIVE',
      'This conversation is still answering. Wait for the answer or cancel it.',
    );
  }
  await deps.db
    .update(conversations)
    .set({ updatedAt: sql`now()` })
    .where(eq(conversations.id, id));
  await enqueueLater(deps, run.id);
  return runDetails(run);
}

export async function listConversations(db: Db, actor: Actor, workspaceId: string) {
  const workspace = await requireWorkspace(db, actor, workspaceId, 'query.run');
  const found = await db
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.workspaceId, workspace.id),
        eq(conversations.authorUserId, actor.userId),
      ),
    )
    .orderBy(desc(conversations.updatedAt))
    .limit(100);
  return found.map(summary);
}

export async function getConversation(db: Db, actor: Actor, workspaceId: string, id: string) {
  const conversation = await requireConversation(db, actor, workspaceId, id);
  const runs = await db
    .select()
    .from(agentRuns)
    .where(eq(agentRuns.conversationId, conversation.id))
    .orderBy(asc(agentRuns.createdAt));
  return { ...summary(conversation), runs: runs.map(runDetails) };
}

export async function renameConversation(
  db: Db,
  actor: Actor,
  workspaceId: string,
  conversationId: string,
  title: string,
) {
  const { id } = await requireConversation(db, actor, workspaceId, conversationId);
  const [renamed] = await db
    .update(conversations)
    .set({ title: cleanText(title.slice(0, TITLE_LENGTH)) })
    .where(eq(conversations.id, id))
    .returning();
  if (!renamed) throw notFound();
  return summary(renamed);
}

/**
 * Removes a conversation with its runs, events and transcripts. A run still working is cancelled
 * first, so that its worker stops. The query executions stay (Q8).
 */
export async function deleteConversation(
  deps: { db: Db; announcer: Announcer },
  actor: Actor,
  workspaceId: string,
  conversationId: string,
) {
  const { id } = await requireConversation(deps.db, actor, workspaceId, conversationId);
  const active = await deps.db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(eq(agentRuns.conversationId, id), inArray(agentRuns.status, ['queued', 'running'])));
  for (const run of active) {
    if (await endRun(deps.db, run.id, { status: 'cancelled' })) {
      await deps.announcer.publish(run.id);
    }
  }
  await deps.db.delete(conversations).where(eq(conversations.id, id));
}
