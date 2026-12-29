import type { Permission } from '@datapilot/contracts';
import {
  type Database,
  organizationMembers,
  organizations,
  workspaceMembers,
  workspaces,
} from '@datapilot/db';
import { and, eq } from 'drizzle-orm';
import { type Actor, can, canSeeWorkspace } from './access.ts';
import { forbidden, notFound, parseId } from './errors.ts';

export type Db = Database['db'];
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Executor = Db | Tx;

/** Reads the person's current roles. Answers 404 to anyone outside the organization. */
export async function loadActor(
  db: Executor,
  userId: string,
  organizationId: string,
): Promise<Actor> {
  const [member] = await db
    .select()
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.organizationId, parseId(organizationId)),
        eq(organizationMembers.userId, userId),
      ),
    );
  if (!member) throw notFound();
  const roles = await db
    .select({ workspaceId: workspaceMembers.workspaceId, role: workspaceMembers.role })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.memberId, member.id));
  return {
    userId,
    organizationId: member.organizationId,
    memberId: member.id,
    organizationRole: member.role,
    workspaceRoles: new Map(roles.map((row) => [row.workspaceId, row.role])),
  };
}

export function requireOrganization(actor: Actor, permission: Permission): void {
  if (!can(actor, permission, { organizationId: actor.organizationId })) throw forbidden();
}

/**
 * The workspace, when it is in the actor's organization and they may see it (else 404) and do
 * this to it (else 403). Every function that takes a workspace id starts here.
 */
export async function requireWorkspace(
  db: Executor,
  actor: Actor,
  workspaceId: string,
  permission?: Permission,
) {
  const [workspace] = await db
    .select()
    .from(workspaces)
    .where(
      and(
        eq(workspaces.id, parseId(workspaceId)),
        eq(workspaces.organizationId, actor.organizationId),
      ),
    );
  if (!workspace || !canSeeWorkspace(actor, workspace.id)) throw notFound();
  const resource = { organizationId: actor.organizationId, workspaceId: workspace.id };
  if (permission && !can(actor, permission, resource)) throw forbidden();
  return workspace;
}

/**
 * Runs a change to an organization. Changes to one organization queue on its row, and the actor's
 * roles are read again behind that lock, so two requests cannot both act on roles that one of
 * them is taking away.
 */
export function changeOrganization<T>(
  db: Db,
  actor: Actor,
  change: (tx: Tx, current: Actor) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await lockOrganization(tx, actor.organizationId);
    return change(tx, await loadActor(tx, actor.userId, actor.organizationId));
  });
}

export async function lockOrganization(tx: Tx, organizationId: string): Promise<void> {
  // `no key update` leaves inserts that only reference the organization free to proceed.
  const [found] = await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .for('no key update');
  if (!found) throw notFound();
}
