import {
  foreignKey,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { agentRuns } from './runs.ts';

export const feedbackVerdictEnum = pgEnum('feedback_verdict', ['right', 'wrong']);
export const feedbackReasonEnum = pgEnum('feedback_reason', [
  'definition',
  'table_filter',
  'missing',
  'other',
]);

const moment = (name: string) => timestamp(name, { withTimezone: true });

/** What a member said about one of their own answers. It goes with its conversation. */
export const answerFeedback = pgTable(
  'answer_feedback',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    workspaceId: uuid('workspace_id').notNull(),
    runId: uuid('run_id').notNull(),
    // No foreign key: what was said outlives the account.
    authorUserId: text('author_user_id').notNull(),
    verdict: feedbackVerdictEnum('verdict').notNull(),
    reason: feedbackReasonEnum('reason'),
    note: text('note'),
    /** A copy of the question, kept only when the member sends it by saying what was wrong. */
    question: text('question'),
    /** “Done” by someone who may approve: closed for all of them. */
    closedByUserId: text('closed_by_user_id'),
    closedAt: moment('closed_at'),
    createdAt: moment('created_at').notNull().defaultNow(),
    updatedAt: moment('updated_at').notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'answer_feedback_run_fk',
      columns: [table.organizationId, table.workspaceId, table.runId],
      foreignColumns: [agentRuns.organizationId, agentRuns.workspaceId, agentRuns.id],
    }).onDelete('cascade'),
    uniqueIndex('answer_feedback_member_unique').on(table.runId, table.authorUserId),
    index('answer_feedback_workspace_index').on(table.workspaceId, table.updatedAt),
  ],
);
