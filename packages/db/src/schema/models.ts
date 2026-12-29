import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { organizations, workspaces } from './tenancy.ts';

export const modelProviderEnum = pgEnum('model_provider', [
  'anthropic',
  'openai',
  'gemini',
  'openrouter',
  'ollama',
]);
export const modelTaskEnum = pgEnum('model_task', ['analysis', 'title', 'discovery', 'refinement']);

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const organizationId = () =>
  uuid('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' });

/** An organization's own access to a provider. The platform's is not stored. */
export const providerConnections = pgTable(
  'provider_connections',
  {
    id: id(),
    organizationId: organizationId(),
    name: text('name').notNull(),
    provider: modelProviderEnum('provider').notNull(),
    /** Only for an Ollama-compatible server. */
    baseUrl: text('base_url'),
    /** AES-256-GCM, bound to this row's id. Null for a server that needs no key. */
    keyCiphertext: text('key_ciphertext'),
    createdAt: createdAt(),
  },
  (table) => [unique('provider_connections_tenant_unique').on(table.organizationId, table.id)],
);

/** One model of one choice. A choice is the rows of one scope and task, in `position` order. */
export const modelChoices = pgTable(
  'model_choices',
  {
    id: id(),
    organizationId: organizationId(),
    /** Null for the organization's own choice. */
    workspaceId: uuid('workspace_id'),
    /** Null for the default of every task. */
    task: modelTaskEnum('task'),
    position: integer('position').notNull(),
    connectionId: uuid('connection_id'),
    /** The platform's access to this provider, instead of a connection. */
    platformProvider: modelProviderEnum('platform_provider'),
    model: text('model').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: 'model_choices_workspace_fk',
      columns: [table.organizationId, table.workspaceId],
      foreignColumns: [workspaces.organizationId, workspaces.id],
    }).onDelete('cascade'),
    // No action on delete: a connection in use cannot be removed.
    foreignKey({
      name: 'model_choices_connection_fk',
      columns: [table.organizationId, table.connectionId],
      foreignColumns: [providerConnections.organizationId, providerConnections.id],
    }),
    unique('model_choices_position_unique')
      .on(table.organizationId, table.workspaceId, table.task, table.position)
      .nullsNotDistinct(),
    check(
      'model_choices_one_access_check',
      sql`(${table.connectionId} is null) <> (${table.platformProvider} is null)`,
    ),
  ],
);
