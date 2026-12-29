import {
  doublePrecision,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { organizations, workspaces } from './tenancy.ts';

export const usageKindEnum = pgEnum('usage_kind', ['run', 'model_test', 'discovery']);

const moment = (name: string) => timestamp(name, { withTimezone: true });
const organizationId = () =>
  uuid('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' });

/**
 * The tokens one piece of work took from one model. It outlives the work: a deleted conversation
 * takes its runs along, and the provider charged for them all the same. It holds no question.
 */
export const usageEntries = pgTable(
  'usage_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: organizationId(),
    /** Null for the organization's own work, and when the workspace is gone. */
    workspaceId: uuid('workspace_id'),
    // No foreign key: the usage outlives the account.
    userId: text('user_id').notNull(),
    kind: usageKindEnum('kind').notNull(),
    /** The agent run, or an id of its own for work that keeps none. No foreign key, see above. */
    sourceId: uuid('source_id').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens').notNull(),
    outputTokens: integer('output_tokens').notNull(),
    /** `YYYY-MM` in the workspace's zone when first counted. */
    month: text('month').notNull(),
    createdAt: moment('created_at').notNull().defaultNow(),
  },
  (table) => [
    // A second model in one run (a fallback, a retry) has a row of its own.
    uniqueIndex('usage_entries_source_unique').on(table.sourceId, table.provider, table.model),
    index('usage_entries_month_index').on(table.organizationId, table.month),
    // The migration narrows `set null` to `workspace_id`, which this builder cannot express.
    foreignKey({
      name: 'usage_entries_workspace_fk',
      columns: [table.organizationId, table.workspaceId],
      foreignColumns: [workspaces.organizationId, workspaces.id],
    }).onDelete('set null'),
  ],
);

/** A price an organization entered itself. None is built in, since prices go stale. */
export const usagePrices = pgTable(
  'usage_prices',
  {
    organizationId: organizationId(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    inputPerMillion: doublePrecision('input_per_million').notNull(),
    outputPerMillion: doublePrecision('output_per_million').notNull(),
    currency: text('currency').notNull(),
    updatedAt: moment('updated_at').notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.provider, table.model] })],
);
