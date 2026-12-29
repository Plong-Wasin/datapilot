import { sql } from 'drizzle-orm';
import {
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { conversations } from './conversations.ts';

export const agentRunStatusEnum = pgEnum('agent_run_status', [
  'queued',
  'running',
  'completed',
  'failed',
  'cancelled',
]);

const moment = (name: string) => timestamp(name, { withTimezone: true });
/** A table of a data source whose schema a model was shown. */
export type SeenTable = { dataSourceId: string; schema: string; name: string };

const ids = (name: string) => jsonb(name).$type<string[]>().notNull().default([]);

export const agentRuns = pgTable(
  'agent_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    workspaceId: uuid('workspace_id').notNull(),
    conversationId: uuid('conversation_id').notNull(),
    /** The actor the run acts for. */
    authorUserId: text('author_user_id').notNull(),
    status: agentRunStatusEnum('status').notNull().default('queued'),
    question: text('question').notNull(),
    /** The workspace's zone when the run counted, so that a later change cannot relabel it. */
    timeZone: text('time_zone').notNull().default('UTC'),
    answer: text('answer'),
    /** The model messages of the completed run, as JSON text, for later questions. */
    transcript: text('transcript'),
    attempts: integer('attempts').notNull().default(0),
    /** Names the attempt that may write. Kept after the end, so that usage can still be added. */
    claim: uuid('claim'),
    leaseExpiresAt: moment('lease_expires_at'),
    /** The sequence number of the latest run event. */
    lastSeq: integer('last_seq').notNull().default(0),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    provider: text('provider'),
    model: text('model'),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    knowledgeVersionIds: ids('knowledge_version_ids'),
    /** Knowledge versions its model could see, those carried over by the conversation included. */
    contextKnowledgeVersionIds: ids('context_knowledge_version_ids'),
    queryExecutionIds: ids('query_execution_ids'),
    /** Executions whose rows its model could see, those carried over by the conversation included. */
    rowExecutionIds: ids('row_execution_ids'),
    /** Tables whose schema its model could see, those carried over by the conversation included. */
    seenTables: jsonb('seen_tables').$type<SeenTable[]>().notNull().default([]),
    createdAt: moment('created_at').notNull().defaultNow(),
    startedAt: moment('started_at'),
    finishedAt: moment('finished_at'),
  },
  (table) => [
    foreignKey({
      name: 'agent_runs_conversation_fk',
      columns: [table.organizationId, table.workspaceId, table.conversationId],
      foreignColumns: [conversations.organizationId, conversations.workspaceId, conversations.id],
    }).onDelete('cascade'),
    // One active run per conversation.
    uniqueIndex('agent_runs_active_unique')
      .on(table.conversationId)
      .where(sql`${table.status} in ('queued', 'running')`),
    unique('agent_runs_tenant_unique').on(table.organizationId, table.workspaceId, table.id),
    index('agent_runs_conversation_index').on(table.conversationId, table.createdAt),
    index('agent_runs_open_index')
      .on(table.status, table.leaseExpiresAt)
      .where(sql`${table.status} in ('queued', 'running')`),
  ],
);

export const runEvents = pgTable(
  'run_events',
  {
    organizationId: uuid('organization_id').notNull(),
    workspaceId: uuid('workspace_id').notNull(),
    runId: uuid('run_id').notNull(),
    seq: integer('seq').notNull(),
    attempt: integer('attempt').notNull(),
    /** A `RunEvent` as JSON text: `jsonb` refuses the NUL a model may write. */
    data: text('data').notNull(),
    createdAt: moment('created_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.seq] }),
    foreignKey({
      name: 'run_events_run_fk',
      columns: [table.organizationId, table.workspaceId, table.runId],
      foreignColumns: [agentRuns.organizationId, agentRuns.workspaceId, agentRuns.id],
    }).onDelete('cascade'),
  ],
);
