import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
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
import { workspaces } from './tenancy.ts';

export const connectorTypeEnum = pgEnum('connector_type', ['postgresql', 'sqlserver']);
export const tlsModeEnum = pgEnum('tls_mode', ['verify', 'unverified', 'off']);
export const modelSharingEnum = pgEnum('model_sharing', ['schema_only', 'schema_and_results']);
export const dataSourceStatusEnum = pgEnum('data_source_status', [
  'untested',
  'ready',
  'write_capable',
  'failed',
]);
export const schemaSyncStatusEnum = pgEnum('schema_sync_status', [
  'queued',
  'running',
  'succeeded',
  'failed',
]);

const id = () => uuid('id').primaryKey().defaultRandom();
const moment = (name: string) => timestamp(name, { withTimezone: true });

export const dataSources = pgTable(
  'data_sources',
  {
    id: id(),
    organizationId: uuid('organization_id').notNull(),
    workspaceId: uuid('workspace_id').notNull(),
    name: text('name').notNull(),
    type: connectorTypeEnum('type').notNull(),
    host: text('host').notNull(),
    port: integer('port').notNull(),
    database: text('database_name').notNull(),
    user: text('user_name').notNull(),
    /** AES-256-GCM, bound to this row's id (D1). Emptied when the data source is deleted. */
    passwordCiphertext: text('password_ciphertext').notNull(),
    tls: tlsModeEnum('tls').notNull(),
    ca: text('ca'),
    /** Made from the bundled sample: screens say the data is made up. It decides nothing else. */
    sample: boolean('sample').notNull().default(false),
    modelSharing: modelSharingEnum('model_sharing').notNull(),
    status: dataSourceStatusEnum('status').notNull().default('untested'),
    testedAt: moment('tested_at'),
    testCode: text('test_code'),
    /** Goes up when the connection changes, so that a sync of the old one is dropped. */
    revision: integer('revision').notNull().default(1),
    /** When it last began to point to another database: agent runs from before are about the old one. */
    repointedAt: moment('repointed_at'),
    createdAt: moment('created_at').notNull().defaultNow(),
    /** Kept after deletion, so that its query executions stay (Q8). */
    deletedAt: moment('deleted_at'),
  },
  (table) => [
    foreignKey({
      name: 'data_sources_workspace_fk',
      columns: [table.organizationId, table.workspaceId],
      foreignColumns: [workspaces.organizationId, workspaces.id],
    }).onDelete('cascade'),
    unique('data_sources_tenant_unique').on(table.organizationId, table.workspaceId, table.id),
  ],
);

/** The tenant columns and composite key every child of a data source carries (T1). */
export const ofDataSource = () => ({
  organizationId: uuid('organization_id').notNull(),
  workspaceId: uuid('workspace_id').notNull(),
  dataSourceId: uuid('data_source_id').notNull(),
});

type TenantColumn = keyof ReturnType<typeof ofDataSource>;

export const dataSourceKey = (name: string, table: Record<TenantColumn, AnyPgColumn>) =>
  foreignKey({
    name,
    columns: [table.organizationId, table.workspaceId, table.dataSourceId],
    foreignColumns: [dataSources.organizationId, dataSources.workspaceId, dataSources.id],
  }).onDelete('cascade');

export const allowedTables = pgTable(
  'allowed_tables',
  {
    ...ofDataSource(),
    schema: text('schema_name').notNull(),
    name: text('table_name').notNull(),
    /** As it was when allowed: a table that became a view is allowed no longer. */
    kind: text('kind').$type<'table' | 'view'>().notNull(),
    createdAt: moment('created_at').notNull().defaultNow(),
  },
  (table) => [
    dataSourceKey('allowed_tables_data_source_fk', table),
    unique('allowed_tables_name_unique').on(table.dataSourceId, table.schema, table.name),
  ],
);

export const schemaSnapshots = pgTable(
  'schema_snapshots',
  {
    id: id(),
    ...ofDataSource(),
    objects: jsonb('objects').notNull(),
    /** What changed since the snapshot before this one. */
    difference: jsonb('difference').notNull(),
    createdAt: moment('created_at').notNull().defaultNow(),
  },
  (table) => [
    dataSourceKey('schema_snapshots_data_source_fk', table),
    index('schema_snapshots_latest_index').on(table.dataSourceId, table.createdAt),
  ],
);

export const schemaSyncs = pgTable(
  'schema_syncs',
  {
    id: id(),
    ...ofDataSource(),
    requestedByUserId: text('requested_by_user_id').notNull(),
    status: schemaSyncStatusEnum('status').notNull().default('queued'),
    /** Held by the worker that runs it. */
    claim: uuid('claim'),
    heartbeatAt: moment('heartbeat_at'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    snapshotId: uuid('snapshot_id'),
    createdAt: moment('created_at').notNull().defaultNow(),
    startedAt: moment('started_at'),
    finishedAt: moment('finished_at'),
  },
  (table) => [
    dataSourceKey('schema_syncs_data_source_fk', table),
    // Two syncs of one data source cannot both be open.
    uniqueIndex('schema_syncs_open_unique')
      .on(table.dataSourceId)
      .where(sql`${table.status} in ('queued', 'running')`),
    index('schema_syncs_latest_index').on(table.dataSourceId, table.createdAt),
  ],
);
