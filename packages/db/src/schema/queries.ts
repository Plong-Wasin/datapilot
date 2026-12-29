import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { dataSourceKey, ofDataSource } from './data-sources.ts';

export const queryOutcomeEnum = pgEnum('query_outcome', [
  'running',
  'succeeded',
  'failed',
  'refused',
]);

const id = () => uuid('id').primaryKey().defaultRandom();
const moment = (name: string) => timestamp(name, { withTimezone: true });

/** One attempt to run one statement, refused attempts included (Q8). */
export const queryExecutions = pgTable(
  'query_executions',
  {
    id: id(),
    ...ofDataSource(),
    // No foreign key: the record outlives the account.
    actorUserId: text('actor_user_id').notNull(),
    sql: text('sql').notNull(),
    /** `schema.table` names the statement read. */
    tables: jsonb('tables').$type<{ schema: string; name: string }[]>().notNull().default([]),
    outcome: queryOutcomeEnum('outcome').notNull().default('running'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    durationMs: integer('duration_ms'),
    rowCount: integer('row_count'),
    truncated: boolean('truncated'),
    createdAt: moment('created_at').notNull().defaultNow(),
  },
  (table) => [
    dataSourceKey('query_executions_data_source_fk', table),
    index('query_executions_latest_index').on(table.dataSourceId, table.createdAt),
  ],
);

export const queryResults = pgTable(
  'query_results',
  {
    id: id(),
    ...ofDataSource(),
    executionId: uuid('execution_id')
      .notNull()
      .references(() => queryExecutions.id, { onDelete: 'cascade' }),
    actorUserId: text('actor_user_id').notNull(),
    tables: jsonb('tables').$type<{ schema: string; name: string }[]>().notNull(),
    /** JSON as text: `jsonb` refuses the NUL a customer database may hold. */
    columns: text('columns').notNull(),
    rows: text('rows').notNull(),
    truncated: boolean('truncated').notNull(),
    expiresAt: moment('expires_at').notNull(),
    createdAt: moment('created_at').notNull().defaultNow(),
  },
  (table) => [
    dataSourceKey('query_results_data_source_fk', table),
    index('query_results_expiry_index').on(table.expiresAt),
  ],
);

/** One running query. The cap counts these across every API and worker process (Q7). */
export const querySlots = pgTable(
  'query_slots',
  {
    id: id(),
    ...ofDataSource(),
    /** After this a slot nobody released is free. */
    expiresAt: moment('expires_at').notNull(),
  },
  (table) => [
    dataSourceKey('query_slots_data_source_fk', table),
    index('query_slots_data_source_index').on(table.dataSourceId),
  ],
);
