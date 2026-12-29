import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { user } from './auth.ts';

export const organizationRoleEnum = pgEnum('organization_role', ['owner', 'admin', 'member']);
export const workspaceRoleEnum = pgEnum('workspace_role', ['admin', 'analyst', 'viewer']);

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const organizations = pgTable('organizations', {
  id: id(),
  name: text('name').notNull(),
  createdAt: createdAt(),
});

const organizationId = () =>
  uuid('organization_id')
    .notNull()
    .references(() => organizations.id, { onDelete: 'cascade' });

export const organizationMembers = pgTable(
  'organization_members',
  {
    id: id(),
    organizationId: organizationId(),
    // Restrict, not cascade: deleting a user must not leave an organization without an owner.
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    role: organizationRoleEnum('role').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique('organization_members_user_unique').on(table.organizationId, table.userId),
    unique('organization_members_tenant_unique').on(table.organizationId, table.id),
    index('organization_members_user_id_index').on(table.userId),
  ],
);

export const workspaces = pgTable(
  'workspaces',
  {
    id: id(),
    organizationId: organizationId(),
    name: text('name').notNull(),
    /** IANA name. Days and months of the workspace's answers and screens are counted in it. */
    timeZone: text('time_zone').notNull().default('UTC'),
    createdAt: createdAt(),
  },
  // Children of a workspace point at this pair, never at `id` alone (T1).
  (table) => [unique('workspaces_tenant_unique').on(table.organizationId, table.id)],
);

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    id: id(),
    organizationId: uuid('organization_id').notNull(),
    workspaceId: uuid('workspace_id').notNull(),
    memberId: uuid('member_id').notNull(),
    role: workspaceRoleEnum('role').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: 'workspace_members_workspace_fk',
      columns: [table.organizationId, table.workspaceId],
      foreignColumns: [workspaces.organizationId, workspaces.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'workspace_members_member_fk',
      columns: [table.organizationId, table.memberId],
      foreignColumns: [organizationMembers.organizationId, organizationMembers.id],
    }).onDelete('cascade'),
    unique('workspace_members_member_unique').on(table.workspaceId, table.memberId),
  ],
);

export const invitations = pgTable(
  'invitations',
  {
    id: id(),
    organizationId: organizationId(),
    email: text('email').notNull(),
    role: organizationRoleEnum('role').notNull(),
    /** A workspace to join on accepting, with the role there. */
    workspaceId: uuid('workspace_id'),
    workspaceRole: workspaceRoleEnum('workspace_role'),
    /** SHA-256 of the token. The token itself is never stored. */
    tokenHash: text('token_hash').notNull().unique(),
    invitedByUserId: text('invited_by_user_id').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    index('invitations_organization_id_index').on(table.organizationId),
    // Deleting the workspace leaves the invitation to the organization. The migration narrows
    // `set null` to `workspace_id`, which this builder cannot express.
    foreignKey({
      name: 'invitations_workspace_fk',
      columns: [table.organizationId, table.workspaceId],
      foreignColumns: [workspaces.organizationId, workspaces.id],
    }).onDelete('set null'),
    check(
      'invitations_workspace_role_check',
      sql`${table.workspaceId} is null or ${table.workspaceRole} is not null`,
    ),
  ],
);
