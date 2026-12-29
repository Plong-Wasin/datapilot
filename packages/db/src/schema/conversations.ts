import { foreignKey, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { workspaces } from './tenancy.ts';

const moment = (name: string) => timestamp(name, { withTimezone: true });

/** A thread of questions and answers, private to its author. Its messages are its agent runs. */
export const conversations = pgTable(
  'conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    workspaceId: uuid('workspace_id').notNull(),
    // No foreign key: the conversation outlives the account.
    authorUserId: text('author_user_id').notNull(),
    title: text('title').notNull(),
    createdAt: moment('created_at').notNull().defaultNow(),
    updatedAt: moment('updated_at').notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: 'conversations_workspace_fk',
      columns: [table.organizationId, table.workspaceId],
      foreignColumns: [workspaces.organizationId, workspaces.id],
    }).onDelete('cascade'),
    unique('conversations_tenant_unique').on(table.organizationId, table.workspaceId, table.id),
    index('conversations_author_index').on(table.workspaceId, table.authorUserId, table.updatedAt),
  ],
);
