import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { dataSourceKey, ofDataSource } from './data-sources.ts';
import type { SeenTable } from './runs.ts';
import { workspaces } from './tenancy.ts';

const moment = (name: string) => timestamp(name, { withTimezone: true });

/** An answer a member saved for their workspace. */
export const reports = pgTable(
  'reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    workspaceId: uuid('workspace_id').notNull(),
    // No foreign key: the report outlives the account.
    authorUserId: text('author_user_id').notNull(),
    title: text('title').notNull(),
    /** The checked program of the answer. It names results and holds no rows. */
    program: text('program').notNull(),
    /**
     * Every table of the rows the answer's model could read, cited or not: its words may speak of
     * them, so the report is hidden by them too (D-2).
     */
    readTables: jsonb('read_tables').$type<SeenTable[]>().notNull().default([]),
    /** The zone the answer was counted in: its times are read in it for good. */
    timeZone: text('time_zone').notNull().default('UTC'),
    createdAt: moment('created_at').notNull().defaultNow(),
    refreshedAt: moment('refreshed_at'),
    refreshedByUserId: text('refreshed_by_user_id'),
  },
  (table) => [
    foreignKey({
      name: 'reports_workspace_fk',
      columns: [table.organizationId, table.workspaceId],
      foreignColumns: [workspaces.organizationId, workspaces.id],
    }).onDelete('cascade'),
    unique('reports_tenant_unique').on(table.organizationId, table.workspaceId, table.id),
    index('reports_latest_index').on(table.workspaceId, table.createdAt),
  ],
);

/** A copy of the rows of one result a report cites, so that it outlives the result (D-1). */
export const reportResults = pgTable(
  'report_results',
  {
    ...ofDataSource(),
    reportId: uuid('report_id').notNull(),
    /** The id the program cites. A refresh replaces the rows and keeps it. */
    resultId: uuid('result_id').notNull(),
    position: integer('position').notNull(),
    sql: text('sql').notNull(),
    tables: jsonb('tables').$type<{ schema: string; name: string }[]>().notNull(),
    /** JSON as text: `jsonb` refuses the NUL a customer database may hold. */
    columns: text('columns').notNull(),
    rows: text('rows').notNull(),
    truncated: boolean('truncated').notNull(),
    /** When the query that read these rows ran. Null on copies made before it was kept. */
    ranAt: moment('ran_at'),
  },
  (table) => [
    primaryKey({ columns: [table.reportId, table.resultId] }),
    foreignKey({
      name: 'report_results_report_fk',
      columns: [table.organizationId, table.workspaceId, table.reportId],
      foreignColumns: [reports.organizationId, reports.workspaceId, reports.id],
    }).onDelete('cascade'),
    dataSourceKey('report_results_data_source_fk', table),
  ],
);
