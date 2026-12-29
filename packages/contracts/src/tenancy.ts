import { z } from 'zod';
import { organizationRole, workspaceRole } from './roles.ts';

// Unknown keys are stripped, so no update can carry an organization or workspace id (T3).
const name = z.string().trim().min(1).max(100);

export const organizationInput = z.object({ name });
/** Which names are zones is the runtime's to say: `timeZoneName`. */
const timeZone = z.string().max(64);
export const workspaceInput = z.object({ name, timeZone: timeZone.optional() });
export const workspaceUpdateInput = z
  .object({ name: name.optional(), timeZone: timeZone.optional() })
  .refine((input) => input.name !== undefined || input.timeZone !== undefined);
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

const REGION =
  /^(Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/|^Etc\/GMT[+-]\d+$/;

/**
 * The runtime's spelling of an IANA time zone name, older names of places included, or
 * `undefined` for one it does not know. An offset such as `+07:00` is not a name, and `US/Eastern`
 * or `ROC` is one that a database server may lack.
 */
export function timeZoneName(value: string): string | undefined {
  try {
    const { timeZone } = new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions();
    if (['UTC', 'Etc/UTC', 'GMT', 'Etc/GMT'].includes(timeZone)) return 'UTC';
    return REGION.test(timeZone) ? timeZone : undefined;
  } catch {
    return undefined;
  }
}
