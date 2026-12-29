// Feedback on an answer. It is stored for the workspace and approves nothing. A question is
// private to its author: whoever reviews sees it only because the member sends it.
import { type AnswerFeedbackInput, answerFeedbackInput } from '@datapilot/contracts';
import { agentRuns, answerFeedback, user } from '@datapilot/db';
import { and, desc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Actor } from '../access/access.ts';
import { notFound, parseId } from '../access/errors.ts';
import { changeOrganization, type Db, requireWorkspace } from '../access/load.ts';
import { getRun } from '../agent-runs/index.ts';
import { cleanText } from '../agent-runs/store.ts';
import { recordAudit } from '../audit/index.ts';
import { AppError } from '../errors.ts';
import { parse } from '../knowledge/content.ts';
import { openVersions } from '../knowledge/read.ts';

/** The most entries the reviewers get at once. */
const LISTED = 200;

/** A member says it about their own answer, and may say otherwise later. */
export async function saveAnswerFeedback(
  db: Db,
  actor: Actor,
  workspaceId: string,
  runId: string,
  input: AnswerFeedbackInput,
) {
  const said = parse(answerFeedbackInput, input);
  // The author of the conversation only, while they may query; else 404 or 403.
  const run = await getRun(db, actor, workspaceId, runId);
  if (run.status !== 'completed') {
    throw new AppError(409, 'RUN_NOT_ANSWERED', 'This question has no answer');
  }
  const wrong = said.verdict === 'wrong' ? said : undefined;
  const values = {
    verdict: said.verdict,
    reason: wrong?.reason ?? null,
    note: wrong?.note ? cleanText(wrong.note) : null,
    question: wrong ? run.question : null,
    // What is said anew is read anew.
    closedByUserId: null,
    closedAt: null,
  };
  return changeOrganization(db, actor, async (tx, current) => {
    const workspace = await requireWorkspace(tx, current, workspaceId, 'query.run');
    const [saved] = await tx
      .insert(answerFeedback)
      .values({
        ...values,
        organizationId: current.organizationId,
        workspaceId: workspace.id,
        runId: run.id,
        authorUserId: current.userId,
      })
      .onConflictDoUpdate({
        target: [answerFeedback.runId, answerFeedback.authorUserId],
        set: { ...values, updatedAt: new Date() },
      })
      .returning({ id: answerFeedback.id });
    if (!saved) throw new Error('feedback was not saved');
    await recordAudit(tx, current, {
      action: 'answer_feedback.saved',
      targetType: 'answer_feedback',
      targetId: saved.id,
      workspaceId: workspace.id,
      changedFields: ['verdict', 'reason', 'note'],
    });
    return { feedback: { verdict: values.verdict, reason: values.reason, note: values.note } };
  });
}

/** What the member said about their own answer, or `null`. */
export async function getAnswerFeedback(db: Db, actor: Actor, workspaceId: string, runId: string) {
  const run = await getRun(db, actor, workspaceId, runId);
  const [found] = await db
    .select({
      verdict: answerFeedback.verdict,
      reason: answerFeedback.reason,
      note: answerFeedback.note,
    })
    .from(answerFeedback)
    .where(and(eq(answerFeedback.runId, run.id), eq(answerFeedback.authorUserId, actor.userId)));
  return { feedback: found ?? null };
}

/**
 * The workspace's feedback, newest first, for whoever may approve its knowledge, each with the
 * definitions its answer used that are still in use and can be corrected.
 */
export async function listAnswerFeedback(db: Db, actor: Actor, workspaceId: string) {
  const workspace = await requireWorkspace(db, actor, workspaceId, 'knowledge.approve');
  const closer = alias(user, 'closer');
  const rows = await db
    .select({
      id: answerFeedback.id,
      runId: answerFeedback.runId,
      memberName: user.name,
      verdict: answerFeedback.verdict,
      reason: answerFeedback.reason,
      note: answerFeedback.note,
      question: answerFeedback.question,
      updatedAt: answerFeedback.updatedAt,
      closedAt: answerFeedback.closedAt,
      closedByName: closer.name,
      used: agentRuns.knowledgeVersionIds,
    })
    .from(answerFeedback)
    .innerJoin(agentRuns, eq(agentRuns.id, answerFeedback.runId))
    .leftJoin(user, eq(user.id, answerFeedback.authorUserId))
    .leftJoin(closer, eq(closer.id, answerFeedback.closedByUserId))
    .where(
      and(
        eq(answerFeedback.organizationId, actor.organizationId),
        eq(answerFeedback.workspaceId, workspace.id),
      ),
    )
    .orderBy(desc(answerFeedback.updatedAt))
    .limit(LISTED);
  const open = await openVersions(
    db,
    actor,
    workspace.id,
    rows.flatMap((row) => (row.verdict === 'wrong' ? row.used : [])),
  );
  return rows.map(({ used, ...entry }) => {
    const found = entry.verdict === 'wrong' ? used.flatMap((id) => open.get(id) ?? []) : [];
    const definitions = new Map(
      found
        .filter((each) => !each.deprecated)
        .map(({ itemId, title, workspaceId }) => [itemId, { itemId, title, workspaceId }]),
    );
    return { ...entry, definitions: [...definitions.values()] };
  });
}

/** “Done”: closes a piece of feedback for everyone who may approve. The first close stands. */
export function closeAnswerFeedback(
  db: Db,
  actor: Actor,
  workspaceId: string,
  feedbackId: string,
) {
  const id = parseId(feedbackId);
  return changeOrganization(db, actor, async (tx, current) => {
    const workspace = await requireWorkspace(tx, current, workspaceId, 'knowledge.approve');
    const [found] = await tx
      .select({ closedAt: answerFeedback.closedAt })
      .from(answerFeedback)
      .where(
        and(
          eq(answerFeedback.id, id),
          eq(answerFeedback.organizationId, current.organizationId),
          eq(answerFeedback.workspaceId, workspace.id),
          eq(answerFeedback.verdict, 'wrong'),
        ),
      );
    if (!found) throw notFound();
    if (found.closedAt) return { ok: true };
    await tx
      .update(answerFeedback)
      .set({ closedByUserId: current.userId, closedAt: new Date() })
      .where(eq(answerFeedback.id, id));
    await recordAudit(tx, current, {
      action: 'answer_feedback.closed',
      targetType: 'answer_feedback',
      targetId: id,
      workspaceId: workspace.id,
      changedFields: ['closedAt'],
    });
    return { ok: true };
  });
}
