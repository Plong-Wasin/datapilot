import { z } from 'zod';

export const connectorType = z.enum(['postgresql', 'sqlserver']);
export const tlsMode = z.enum(['verify', 'unverified', 'off']);
/** What may reach a model provider (D8). */
export const modelSharing = z.enum(['schema_only', 'schema_and_results']);

const text = (max: number) => z.string().trim().min(1).max(max);

const connection = {
  host: text(253),
  port: z.number().int().min(1).max(65535),
  database: text(128),
  user: text(128),
  password: z.string().min(1).max(1024),
  tls: tlsMode,
  ca: z.string().max(20_000),
};

export const dataSourceTestInput = z.object({
  ...connection,
  type: connectorType,
  tls: tlsMode.default('verify'),
  ca: connection.ca.optional(),
});

/** `modelSharing` has no default: the person connecting chooses (D8). */
export const dataSourceInput = dataSourceTestInput.extend({ name: text(100), modelSharing });

/** The kind of database cannot change. An empty `ca` removes it. */
export const dataSourceUpdateInput = z
  .object({ ...connection, name: text(100), modelSharing })
  .partial();

export const allowedTablesInput = z.object({
  tables: z.array(z.object({ schema: z.string().max(128), name: z.string().max(128) })).max(5000),
});

// Longer than the guard accepts, so that the guard refuses it and the refusal is recorded (Q8).
export const queryInput = z.object({ sql: z.string().min(1).max(1_000_000) });

export const resultPageInput = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

export type DataSourceTestInput = z.infer<typeof dataSourceTestInput>;
export type DataSourceInput = z.infer<typeof dataSourceInput>;
export type DataSourceUpdateInput = z.infer<typeof dataSourceUpdateInput>;
export type ModelSharing = z.infer<typeof modelSharing>;

export const SCHEMA_SYNC_QUEUE = 'schema-sync';
/** The payload holds ids only. */
export type SchemaSyncJob = { syncId: string };
export const SCHEMA_SYNC_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: true,
  removeOnFail: 100,
} as const;
