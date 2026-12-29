import { createHash, randomBytes } from 'node:crypto';
import { type OrganizationRole, organizationRoleRank } from '@datapilot/contracts';
import { invitations, organizationMembers, user } from '@datapilot/db';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { type Actor, can } from '../access/access.ts';
import { forbidden, notFound, parseId } from '../access/errors.ts';
import {
  changeOrganization,
  type Db,
  loadActor,
  lockOrganization,
  requireOrganization,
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
  expiresAt: invitations.expiresAt,
  createdAt: invitations.createdAt,
};

const open = () => and(isNull(invitations.acceptedAt), isNull(invitations.revokedAt));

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

/** Returns the token once. Only its hash is kept. An earlier open invitation is revoked. */
export function createInvitation(
  db: Db,
  actor: Actor,
  input: { email: string; role: OrganizationRole },
) {
  const email = input.email.toLowerCase();
  return changeOrganization(db, actor, async (tx, current) => {
    if (!mayGrant(current, input.role)) throw forbidden();
    if (await isMember(tx, current.organizationId, email)) throw alreadyMember();
    await tx
      .update(invitations)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(invitations.organizationId, current.organizationId),
          eq(invitations.email, email),
          open(),
        ),
      );
    const token = randomBytes(32).toString('base64url');
    const [invitation] = await tx
      .insert(invitations)
      .values({
        organizationId: current.organizationId,
        email,
        role: input.role,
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
      changedFields: ['email', 'role'],
    });
    return { invitation, token };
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
    const [invitation] = await tx
      .select()
      .from(invitations)
      .where(
        and(eq(invitations.tokenHash, tokenHash), gt(invitations.expiresAt, new Date()), open()),
      );
    if (!invitation) throw invalid();
    const [account] = await tx.select().from(user).where(eq(user.id, userId));
    if (account?.email.toLowerCase() !== invitation.email) {
      throw new AppError(403, 'INVITATION_WRONG_EMAIL', 'This invitation is for another email');
    }
    if (await isMember(tx, invitation.organizationId, invitation.email)) throw alreadyMember();
    // An invitation is no stronger than what its inviter may still grant.
    const inviter = await loadActor(
      tx,
      invitation.invitedByUserId,
      invitation.organizationId,
    ).catch(() => undefined);
    if (!inviter || !mayGrant(inviter, invitation.role)) throw invalid();

    const [member] = await tx
      .insert(organizationMembers)
      .values({ organizationId: invitation.organizationId, userId, role: invitation.role })
      .returning();
    if (!member) throw new Error('member was not inserted');
    await tx
      .update(invitations)
      .set({ acceptedAt: new Date() })
      .where(eq(invitations.id, invitation.id));
    await recordAudit(tx, await loadActor(tx, userId, invitation.organizationId), {
      action: 'invitation.accepted',
      targetType: 'invitation',
      targetId: invitation.id,
    });
    return { organizationId: invitation.organizationId, role: member.role };
  });
}
