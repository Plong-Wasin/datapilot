import { z } from 'zod';
import { organizationRole, workspaceRole } from './roles.ts';

// Unknown keys are stripped, so no update can carry an organization or workspace id (T3).
const name = z.string().trim().min(1).max(100);

export const organizationInput = z.object({ name });
export const workspaceInput = z.object({ name });
export const memberRoleInput = z.object({ role: organizationRole });
export const workspaceMemberInput = z.object({ memberId: z.string(), role: workspaceRole });
export const workspaceMemberRoleInput = z.object({ role: workspaceRole });
export const invitationInput = z.object({
  email: z.email().max(254),
  role: organizationRole,
  /** A workspace of the organization to join on accepting. */
  workspace: z.object({ workspaceId: z.string(), role: workspaceRole }).optional(),
});
export const acceptInvitationInput = z.object({ token: z.string().min(1).max(200) });
export const previewInvitationInput = acceptInvitationInput;
