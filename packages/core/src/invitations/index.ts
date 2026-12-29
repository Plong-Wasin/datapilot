import { createHash, randomBytes } from 'node:crypto';
import {
  type OrganizationRole,
  organizationRoleRank,
  type WorkspaceRole,
} from '@datapilot/contracts';
import {
  invitations,
  organizationMembers,
  organizations,
  user,
  workspaceMembers,
  workspaces,
} from '@datapilot/db';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { type Actor, can } from '../access/access.ts';
import { forbidden, notFound, parseId } from '../access/errors.ts';
import {
  changeOrganization,
  type Db,
  type Executor,
  loadActor,
  lockOrganization,
  requireOrganization,
  requireWorkspace,
  type Tx,
} from '../access/load.ts';
import { recordAudit } from '../audit/index.ts';
import { AppError } from '../errors.ts';

const LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

// Everything except the token hash.
const columns = {
  id: invitations.id,
  email: invitations.email,
  role: invitations.role,
  workspaceId: invitations.workspaceId,
  workspaceRole: invitations.workspaceRole,
  expiresAt: invitations.expiresAt,
  createdAt: invitations.createdAt,
};

const open = () => and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt));
const usable = (tokenHash: string) =>
  and(eq(invitations.tokenHash, tokenHash), gt(invitations.expiresAt, new Date()), open());

const alreadyMember = () =>
  new AppError(409, 'ALREADY_MEMBER', 'This person is already a member of the organization');

const invalid = () =>
  new AppError(404, 'INVITATION_INVALID', 'This invitation is used, expired or does not exist');

async function isMember(tx: Tx, organizationId: string, email: string) {
  const found = await tx
    .select({ id: organizationMembers.id })
    .from(organizationMembers)
    .innerJoin(user, eq(user.id, organizationMembers.userId))
    .where(
      and(
        eq(organizationMembers.organizationId, organizationId),
        eq(sql`lower(${user.email})`, email),
      ),
    );
  return found.length > 0;
}

/** Whether the actor may hand out this role: nobody grants above their own. */
const mayGrant = (actor: Actor, role: OrganizationRole) =>
  can(actor, 'organization.members', { organizationId: actor.organizationId }) &&
  organizationRoleRank(role) <= organizationRoleRank(actor.organizationRole);

/** The inviter as they are now, when they may still grant what the invitation holds. */
async function grantingInviter(
  db: Executor,
  invitation: typeof invitations.$inferSelect,
): Promise<Actor | undefined> {
  const { invitedByUserId, organizationId, workspaceId } = invitation;
  const inviter = await loadActor(db, invitedByUserId, organizationId).catch(() => undefined);
  if (!inviter || !mayGrant(inviter, invitation.role)) return undefined;
  if (workspaceId && !can(inviter, 'workspace.manage', { organizationId, workspaceId })) {
    return undefined;
  }
  return inviter;
}

/**
 * Returns the token once. Only its hash is kept. An earlier open invitation is revoked, and
 * `replaced` says whether its link still worked until now.
 */
export function createInvitation(
  db: Db,
  actor: Actor,
  input: {
    email: string;
    role: OrganizationRole;
    workspace?: { workspaceId: string; role: WorkspaceRole };
  },
) {
  const email = input.email.toLowerCase();
  return changeOrganization(db, actor, async (tx, current) => {
    if (!mayGrant(current, input.role)) throw forbidden();
    const workspace = input.workspace
      ? await requireWorkspace(tx, current, input.workspace.workspaceId, 'workspace.manage')
      : undefined;
    if (await isMember(tx, current.organizationId, email)) throw alreadyMember();
    const earlier = await tx
      .update(invitations)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(invitations.organizationId, current.organizationId),
          eq(invitations.email, email),
          open(),
        ),
      )
      .returning({ expiresAt: invitations.expiresAt });
    const replaced = earlier.some((each) => each.expiresAt > new Date());
    const token = randomBytes(32).toString('base64url');
    const [invitation] = await tx
      .insert(invitations)
      .values({
        organizationId: current.organizationId,
        email,
        role: input.role,
        workspaceId: workspace?.id,
        workspaceRole: workspace ? input.workspace?.role : undefined,
        tokenHash: hashToken(token),
        invitedByUserId: current.userId,
        expiresAt: new Date(Date.now() + LIFETIME_MS),
      })
      .returning(columns);
    if (!invitation) throw new Error('invitation was not inserted');
    await recordAudit(tx, current, {
      action: 'invitation.created',
      targetType: 'invitation',
      targetId: invitation.id,
      workspaceId: workspace?.id,
      changedFields: workspace ? ['email', 'role', 'workspaceRole'] : ['email', 'role'],
    });
    return { invitation, token, replaced };
  });
}

/** Invitations that can still be accepted. */
export async function listInvitations(db: Db, actor: Actor) {
  requireOrganization(actor, 'organization.members');
  return db
    .select(columns)
    .from(invitations)
    .where(
      and(
        eq(invitations.organizationId, actor.organizationId),
        gt(invitations.expiresAt, new Date()),
        open(),
      ),
    )
    .orderBy(desc(invitations.createdAt));
}

export function revokeInvitation(db: Db, actor: Actor, invitationId: string) {
  return changeOrganization(db, actor, async (tx, current) => {
    requireOrganization(current, 'organization.members');
    const [revoked] = await tx
      .update(invitations)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(invitations.id, parseId(invitationId)),
          eq(invitations.organizationId, current.organizationId),
          open(),
        ),
      )
      .returning({ id: invitations.id });
    if (!revoked) throw notFound();
    await recordAudit(tx, current, {
      action: 'invitation.revoked',
      targetType: 'invitation',
      targetId: revoked.id,
    });
  });
}

/**
 * What a token would grant, for someone who may not be signed in yet. Every token that cannot be
 * accepted answers the same, so nothing tells a used one from one that never existed.
 */
export async function previewInvitation(db: Db, token: string) {
  const [invitation] = await db
    .select()
    .from(invitations)
    .where(usable(hashToken(token)));
  if (!invitation) throw invalid();
  if (!(await grantingInviter(db, invitation))) throw invalid();
  const [names] = await db
    .select({ organizationName: organizations.name, inviterName: user.name })
    .from(organizations)
    .innerJoin(user, eq(user.id, invitation.invitedByUserId))
    .where(eq(organizations.id, invitation.organizationId));
  if (!names) throw invalid();
  const [workspace] = invitation.workspaceId
    ? await db
        .select({ name: workspaces.name })
        .from(workspaces)
        .where(eq(workspaces.id, invitation.workspaceId))
    : [];
  return {
    ...names,
    role: invitation.role,
    workspace:
      workspace && invitation.workspaceRole
        ? { name: workspace.name, role: invitation.workspaceRole }
        : null,
    email: invitation.email,
  };
}

/** `userId` comes from the session: the account's email must be the invited one. */
export function acceptInvitation(db: Db, userId: string, token: string) {
  const tokenHash = hashToken(token);
  return db.transaction(async (tx) => {
    const [found] = await tx
      .select({ organizationId: invitations.organizationId })
      .from(invitations)
      .where(eq(invitations.tokenHash, tokenHash));
    if (!found) throw invalid();
    await lockOrganization(tx, found.organizationId);
    // Read behind the lock, so a second accept or a revoke that ran first is seen.
    const [invitation] = await tx.select().from(invitations).where(usable(tokenHash));
    if (!invitation) throw invalid();
    const [account] = await tx.select().from(user).where(eq(user.id, userId));
    if (account?.email.toLowerCase() !== invitation.email) {
      throw new AppError(403, 'INVITATION_WRONG_EMAIL', 'This invitation is for another email');
    }
    if (await isMember(tx, invitation.organizationId, invitation.email)) throw alreadyMember();
    // An invitation is no stronger than what its inviter may still grant.
    if (!(await grantingInviter(tx, invitation))) throw invalid();

    const [member] = await tx
      .insert(organizationMembers)
      .values({ organizationId: invitation.organizationId, userId, role: invitation.role })
      .returning();
    if (!member) throw new Error('member was not inserted');
    await tx
      .update(invitations)
      .set({ acceptedAt: new Date() })
      .where(eq(invitations.id, invitation.id));
    const actor = await loadActor(tx, userId, invitation.organizationId);
    await recordAudit(tx, actor, {
      action: 'invitation.accepted',
      targetType: 'invitation',
      targetId: invitation.id,
    });
    // A deleted workspace has already cleared `workspaceId`: the person still joins.
    const { workspaceId, workspaceRole } = invitation;
    if (workspaceId && workspaceRole) {
      await tx.insert(workspaceMembers).values({
        organizationId: invitation.organizationId,
        workspaceId,
        memberId: member.id,
        role: workspaceRole,
      });
      await recordAudit(tx, actor, {
        action: 'workspace_member.added',
        targetType: 'member',
        targetId: member.id,
        workspaceId,
        changedFields: ['role'],
      });
    }
    return { organizationId: invitation.organizationId, role: member.role, workspaceId };
  });
}
