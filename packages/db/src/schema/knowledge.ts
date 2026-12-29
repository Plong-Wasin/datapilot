import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { dataSourceKey, dataSources, ofDataSource } from './data-sources.ts';
import { organizations, workspaces } from './tenancy.ts';

export const knowledgeTypeEnum = pgEnum('knowledge_type', [
  'table',
  'relationship',
  'term',
  'rule',
  'metric',
  'query',
  'quality',
  'analysis',
]);
export const knowledgeStateEnum = pgEnum('knowledge_state', ['active', 'deprecated']);
export const knowledgeStatusEnum = pgEnum('knowledge_status', [
  'draft',
  'pending',
  'approved',
  'rejected',
  'superseded',
]);
export const knowledgeOriginEnum = pgEnum('knowledge_origin', ['person', 'ai']);
export const knowledgeConfidenceEnum = pgEnum('knowledge_confidence', ['low', 'medium', 'high']);
export const knowledgeDiscoveryStatusEnum = pgEnum('knowledge_discovery_status', [
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
]);

const id = () => uuid('id').primaryKey().defaultRandom();
const moment = (name: string) => timestamp(name, { withTimezone: true });

/**
 * One piece of business understanding. Its scope is the organization (no workspace), a workspace
 * (no data source) or a data source, and never changes.
 */
export const knowledgeItems = pgTable(
  'knowledge_items',
  {
    id: id(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id'),
    dataSourceId: uuid('data_source_id'),
    type: knowledgeTypeEnum('type').notNull(),
    /** The normalised title, or the object it describes. */
    subject: text('subject').notNull(),
    approvedVersionId: uuid('approved_version_id'),
    state: knowledgeStateEnum('state').notNull().default('active'),
    createdAt: moment('created_at').notNull().defaultNow(),
  },
  (table) => [
    // A null column leaves a composite key unchecked, which is what the wider scopes need.
    foreignKey({
      name: 'knowledge_items_workspace_fk',
      columns: [table.organizationId, table.workspaceId],
      foreignColumns: [workspaces.organizationId, workspaces.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'knowledge_items_data_source_fk',
      columns: [table.organizationId, table.workspaceId, table.dataSourceId],
      foreignColumns: [dataSources.organizationId, dataSources.workspaceId, dataSources.id],
    }).onDelete('cascade'),
    check(
      'knowledge_items_scope_check',
      sql`${table.dataSourceId} is null or ${table.workspaceId} is not null`,
    ),
    unique('knowledge_items_tenant_unique').on(table.organizationId, table.id),
    index('knowledge_items_scope_index').on(table.organizationId, table.workspaceId, table.type),
  ],
);

export const knowledgeVersions = pgTable(
  'knowledge_versions',
  {
    id: id(),
    organizationId: uuid('organization_id').notNull(),
    itemId: uuid('item_id').notNull(),
    number: integer('number').notNull(),
    status: knowledgeStatusEnum('status').notNull().default('draft'),
    title: text('title').notNull(),
    body: text('body').notNull(),
    details: jsonb('details').notNull().default({}),
    references: jsonb('table_references').notNull().default([]),
    origin: knowledgeOriginEnum('origin').notNull(),
    // No foreign keys: versions outlive accounts, runs and discoveries.
    authorUserId: text('author_user_id').notNull(),
    agentRunId: uuid('agent_run_id'),
    discoveryId: uuid('discovery_id'),
    evidence: jsonb('evidence').notNull().default({}),
    confidence: knowledgeConfidenceEnum('confidence'),
    reason: text('reason'),
    impact: text('impact'),
    reviewerUserId: text('reviewer_user_id'),
    reviewedAt: moment('reviewed_at'),
    reviewNote: text('review_note'),
    reviewerEdited: boolean('reviewer_edited').notNull().default(false),
    /** An approver said later that it still holds: the database had moved, or a column was gone. */
    confirmedByUserId: text('confirmed_by_user_id'),
    confirmedAt: moment('confirmed_at'),
    /** The removed columns they said it holds without. */
    confirmedMissing: jsonb('confirmed_missing').notNull().default([]),
    /** Changes with every change of an open version, so that a save can name what it read. */
    updatedAt: moment('updated_at').notNull().defaultNow(),
    createdAt: moment('created_at').notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'knowledge_versions_item_fk',
      columns: [table.organizationId, table.itemId],
      foreignColumns: [knowledgeItems.organizationId, knowledgeItems.id],
    }).onDelete('cascade'),
    unique('knowledge_versions_number_unique').on(table.itemId, table.number),
    uniqueIndex('knowledge_versions_approved_unique')
      .on(table.itemId)
      .where(sql`${table.status} = 'approved'`),
    // One open version from people and one from AI.
    uniqueIndex('knowledge_versions_open_unique')
      .on(table.itemId, table.origin)
      .where(sql`${table.status} in ('draft', 'pending')`),
    index('knowledge_versions_organization_index').on(table.organizationId, table.status),
    index('knowledge_versions_agent_run_index').on(table.agentRunId),
  ],
);

/** One per started discovery of a data source. */
export const knowledgeDiscoveries = pgTable(
  'knowledge_discoveries',
  {
    id: id(),
    ...ofDataSource(),
    requestedByUserId: text('requested_by_user_id').notNull(),
    status: knowledgeDiscoveryStatusEnum('status').notNull().default('queued'),
    /** Counts of what was looked at, proposed and dropped. */
    progress: jsonb('progress').notNull().default({}),
    /** Held by the worker that runs it. */
    claim: uuid('claim'),
    heartbeatAt: moment('heartbeat_at'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    provider: text('provider'),
    model: text('model'),
    inputTokens: integer('input_tokens').notNull().default(0),
    outputTokens: integer('output_tokens').notNull().default(0),
    createdAt: moment('created_at').notNull().defaultNow(),
    startedAt: moment('started_at'),
    finishedAt: moment('finished_at'),
  },
  (table) => [
    dataSourceKey('knowledge_discoveries_data_source_fk', table),
    uniqueIndex('knowledge_discoveries_open_unique')
      .on(table.dataSourceId)
      .where(sql`${table.status} in ('queued', 'running')`),
    index('knowledge_discoveries_latest_index').on(table.dataSourceId, table.createdAt),
  ],
);
