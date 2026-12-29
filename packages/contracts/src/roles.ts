import { z } from 'zod';

/** Highest first: `organizationRoleRank` depends on the order. */
export const ORGANIZATION_ROLES = ['owner', 'admin', 'member'] as const;
export const WORKSPACE_ROLES = ['admin', 'analyst', 'viewer'] as const;

/** One for each row of the permission table in the specification. */
export const PERMISSIONS = [
  'organization.manage',
  'organization.members',
  'workspace.create',
  'workspace.manage',
  'datasource.manage',
  'query.run',
  'knowledge.view',
  'knowledge.write',
  'knowledge.approve',
  'audit.view',
  'report.view',
  'report.write',
  'usage.view',
  'usage.price',
] as const;

export const organizationRole = z.enum(ORGANIZATION_ROLES);
export const workspaceRole = z.enum(WORKSPACE_ROLES);

export type OrganizationRole = z.infer<typeof organizationRole>;
export type WorkspaceRole = z.infer<typeof workspaceRole>;
export type Permission = (typeof PERMISSIONS)[number];

export const organizationRoleRank = (role: OrganizationRole) =>
  ORGANIZATION_ROLES.length - ORGANIZATION_ROLES.indexOf(role);
