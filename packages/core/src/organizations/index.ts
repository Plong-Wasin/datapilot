import { type OrganizationRole, organizationRoleRank } from '@datapilot/contracts';
import { organizationMembers, organizations, user } from '@datapilot/db';
import { and, asc, count, eq, inArray } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { forbidden, notFound, parseId } from '../access/errors.ts';
import { changeOrganization, type Db, requireOrganization, type Tx } from '../access/load.ts';
import { recordAudit } from '../audit/index.ts';
import { AppError } from '../errors.ts';

/** Anyone signed in may create an organization, and is its first owner. */
export function createOrganization(db: Db, userId: string, input: { name: string }) {
  return db.transaction(async (tx) => {
    const [organization] = await tx.insert(organizations).values({ name: input.name }).returning();
    if (!organization) throw new Error('organization was not inserted');
    const [member] = await tx
      .insert(organizationMembers)
      .values({ organizationId: organization.id, userId, role: 'owner' })
      .returning();
    if (!member) throw new Error('owner was not inserted');
    const actor: Actor = {
      userId,
      organizationId: organization.id,
      memberId: member.id,
      organizationRole: 'owner',
      workspaceRoles: new Map(),
    };
    await recordAudit(tx, actor, {
      action: 'organization.created',
      targetType: 'organization',
      targetId: organization.id,
      changedFields: ['name'],
    });
    return organization;
  });
}

export function listOrganizations(db: Db, userId: string) {
  return db
    .select({ id: organizations.id, name: organizations.name, role: organizationMembers.role })
    .from(organizations)
    .innerJoin(organizationMembers, eq(organizationMembers.organizationId, organizations.id))
    .where(eq(organizationMembers.userId, userId))
    .orderBy(asc(organizations.createdAt));
}

export async function getOrganization(db: Db, actor: Actor) {
  const [organization] = await db
    .select()
    .from(organizations)
    .where(eq(organizations.id, actor.organizationId));
  if (!organization) throw notFound();
  return organization;
}

/**
 * A person's own place in the organization: any member may read it. `contacts` names the owners
 * and admins, so someone with no workspace knows whom to ask.
 */
export async function getMembership(db: Db, actor: Actor) {
  const contacts = await db
    .select({ name: user.name, email: user.email, role: organizationMembers.role })
    .from(organizationMembers)
    .innerJoin(user, eq(user.id, organizationMembers.userId))
    .where(
      and(
        eq(organizationMembers.organizationId, actor.organizationId),
        inArray(organizationMembers.role, ['owner', 'admin']),
      ),
    )
    .orderBy(asc(organizationMembers.createdAt));
  return {
    memberId: actor.memberId,
    role: actor.organizationRole,
    workspaces: [...actor.workspaceRoles].map(([workspaceId, role]) => ({ workspaceId, role })),
    contacts,
  };
}

export function renameOrganization(db: Db, actor: Actor, input: { name: string }) {
  return changeOrganization(db, actor, async (tx, current) => {
    requireOrganization(current, 'organization.manage');
    const [organization] = await tx
      .update(organizations)
      .set({ name: input.name })
      .where(eq(organizations.id, current.organizationId))
      .returning();
    await recordAudit(tx, current, {
      action: 'organization.renamed',
      targetType: 'organization',
      targetId: current.organizationId,
      changedFields: ['name'],
    });
    return organization;
  });
}

/** Takes everything the organization owns with it, its audit log included. */
export function deleteOrganization(db: Db, actor: Actor) {
  return changeOrganization(db, actor, async (tx, current) => {
    requireOrganization(current, 'organization.manage');
    await tx.delete(organizations).where(eq(organizations.id, current.organizationId));
  });
}

export async function listMembers(db: Db, actor: Actor) {
  requireOrganization(actor, 'organization.members');
  return db
    .select({
      id: organizationMembers.id,
      role: organizationMembers.role,
      name: user.name,
      email: user.email,
    })
    .from(organizationMembers)
    .innerJoin(user, eq(user.id, organizationMembers.userId))
    .where(eq(organizationMembers.organizationId, actor.organizationId))
    .orderBy(asc(organizationMembers.createdAt));
}

async function findMember(tx: Tx, organizationId: string, memberId: string) {
  const [member] = await tx
    .select()
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.id, parseId(memberId)),
        eq(organizationMembers.organizationId, organizationId),
      ),
    );
  if (!member) throw notFound();
  return member;
}

/** Only an owner changes an owner, and an organization always keeps one. */
async function guardOwner(tx: Tx, actor: Actor, targetRole: OrganizationRole) {
  if (targetRole !== 'owner') return;
  requireOrganization(actor, 'organization.manage');
  const [owners] = await tx
    .select({ total: count() })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.organizationId, actor.organizationId),
        eq(organizationMembers.role, 'owner'),
      ),
    );
  if ((owners?.total ?? 0) <= 1) {
    throw new AppError(409, 'LAST_OWNER', 'An organization must keep at least one owner');
  }
}

export function changeMemberRole(db: Db, actor: Actor, memberId: string, role: OrganizationRole) {
  return changeOrganization(db, actor, async (tx, current) => {
    requireOrganization(current, 'organization.members');
    const member = await findMember(tx, current.organizationId, memberId);
    if (organizationRoleRank(role) > organizationRoleRank(current.organizationRole)) {
      throw forbidden();
    }
    if (member.role === role) return member;
    await guardOwner(tx, current, member.role);
    const [updated] = await tx
      .update(organizationMembers)
      .set({ role })
      .where(eq(organizationMembers.id, member.id))
      .returning();
    await recordAudit(tx, current, {
      action: 'member.role_changed',
      targetType: 'member',
      targetId: member.id,
      changedFields: ['role'],
    });
    return updated;
  });
}

/** Removes a member. Anyone may remove themselves, which is leaving. */
export function removeMember(db: Db, actor: Actor, memberId: string) {
  return changeOrganization(db, actor, async (tx, current) => {
    const leaving = memberId.toLowerCase() === current.memberId;
    if (!leaving) requireOrganization(current, 'organization.members');
    const member = await findMember(tx, current.organizationId, memberId);
    // Leaving needs no permission, but the last owner still cannot.
    await guardOwner(tx, current, member.role);
    await tx.delete(organizationMembers).where(eq(organizationMembers.id, member.id));
    await recordAudit(tx, current, {
      action: 'member.removed',
      targetType: 'member',
      targetId: member.id,
    });
  });
}
