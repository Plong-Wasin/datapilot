import { timeZoneName, type WorkspaceRole } from '@datapilot/contracts';
import { organizationMembers, user, workspaceMembers, workspaces } from '@datapilot/db';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { notFound, parseId } from '../access/errors.ts';
import {
  changeOrganization,
  type Db,
  requireOrganization,
  requireWorkspace,
  type Tx,
} from '../access/load.ts';
import { recordAudit } from '../audit/index.ts';
import { AppError } from '../errors.ts';

function knownTimeZone(value: string) {
  const name = timeZoneName(value);
  if (!name) throw new AppError(422, 'UNKNOWN_TIME_ZONE', 'This time zone is not known');
  return name;
}

export function createWorkspace(
  db: Db,
  actor: Actor,
  input: { name: string; timeZone?: string },
) {
  return changeOrganization(db, actor, async (tx, current) => {
    requireOrganization(current, 'workspace.create');
    const [workspace] = await tx
      .insert(workspaces)
      .values({
        organizationId: current.organizationId,
        name: input.name,
        timeZone: knownTimeZone(input.timeZone ?? 'UTC'),
      })
      .returning();
    if (!workspace) throw new Error('workspace was not inserted');
    await recordAudit(tx, current, {
      action: 'workspace.created',
      targetType: 'workspace',
      targetId: workspace.id,
      workspaceId: workspace.id,
      changedFields: ['name', 'timeZone'],
    });
    return workspace;
  });
}

/** The workspaces the actor can see. */
export function listWorkspaces(db: Db, actor: Actor) {
  return db
    .select()
    .from(workspaces)
    .where(
      and(
        eq(workspaces.organizationId, actor.organizationId),
        actor.organizationRole === 'member'
          ? inArray(workspaces.id, [...actor.workspaceRoles.keys()])
          : undefined,
      ),
    )
    .orderBy(asc(workspaces.createdAt));
}

export function getWorkspace(db: Db, actor: Actor, workspaceId: string) {
  return requireWorkspace(db, actor, workspaceId);
}

export function updateWorkspace(
  db: Db,
  actor: Actor,
  workspaceId: string,
  input: { name?: string; timeZone?: string },
) {
  return changeOrganization(db, actor, async (tx, current) => {
    const workspace = await requireWorkspace(tx, current, workspaceId, 'workspace.manage');
    const name = input.name;
    const timeZone = input.timeZone === undefined ? undefined : knownTimeZone(input.timeZone);
    const zoned = timeZone !== undefined && timeZone !== workspace.timeZone;
    if (name === undefined && !zoned) return workspace;
    const [updated] = await tx
      .update(workspaces)
      .set({ name, timeZone })
      .where(eq(workspaces.id, workspace.id))
      .returning();
    const record = (action: string, field: string) =>
      recordAudit(tx, current, {
        action,
        targetType: 'workspace',
        targetId: workspace.id,
        workspaceId: workspace.id,
        changedFields: [field],
      });
    if (name !== undefined) await record('workspace.renamed', 'name');
    if (zoned) await record('workspace.time_zone_changed', 'timeZone');
    return updated;
  });
}

const person = { memberId: organizationMembers.id, name: user.name, email: user.email };

export async function listWorkspaceMembers(db: Db, actor: Actor, workspaceId: string) {
  const workspace = await requireWorkspace(db, actor, workspaceId, 'workspace.manage');
  return db
    .select({ ...person, role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(organizationMembers, eq(organizationMembers.id, workspaceMembers.memberId))
    .innerJoin(user, eq(user.id, organizationMembers.userId))
    .where(eq(workspaceMembers.workspaceId, workspace.id))
    .orderBy(asc(workspaceMembers.createdAt));
}

/** The organization's members, for whoever manages this workspace to choose from. */
export async function listCandidates(db: Db, actor: Actor, workspaceId: string) {
  await requireWorkspace(db, actor, workspaceId, 'workspace.manage');
  return db
    .select(person)
    .from(organizationMembers)
    .innerJoin(user, eq(user.id, organizationMembers.userId))
    .where(eq(organizationMembers.organizationId, actor.organizationId))
    .orderBy(asc(organizationMembers.createdAt));
}

async function findWorkspaceMember(tx: Tx, workspaceId: string, memberId: string) {
  const [found] = await tx
    .select()
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, workspaceId),
        eq(workspaceMembers.memberId, parseId(memberId)),
      ),
    );
  return found;
}

export function addWorkspaceMember(
  db: Db,
  actor: Actor,
  workspaceId: string,
  input: { memberId: string; role: WorkspaceRole },
) {
  return changeOrganization(db, actor, async (tx, current) => {
    const workspace = await requireWorkspace(tx, current, workspaceId, 'workspace.manage');
    // T4: the id in the body must belong to the organization of the workspace.
    const [member] = await tx
      .select({ id: organizationMembers.id })
      .from(organizationMembers)
      .where(
        and(
          eq(organizationMembers.id, parseId(input.memberId)),
          eq(organizationMembers.organizationId, current.organizationId),
        ),
      );
    if (!member) throw notFound();
    if (await findWorkspaceMember(tx, workspace.id, member.id)) {
      throw new AppError(409, 'ALREADY_MEMBER', 'This person is already in the workspace');
    }
    const [added] = await tx
      .insert(workspaceMembers)
      .values({
        organizationId: current.organizationId,
        workspaceId: workspace.id,
        memberId: member.id,
        role: input.role,
      })
      .returning();
    await recordAudit(tx, current, {
      action: 'workspace_member.added',
      targetType: 'member',
      targetId: member.id,
      workspaceId: workspace.id,
      changedFields: ['role'],
    });
    return added;
  });
}

export function changeWorkspaceMemberRole(
  db: Db,
  actor: Actor,
  workspaceId: string,
  memberId: string,
  role: WorkspaceRole,
) {
  return changeOrganization(db, actor, async (tx, current) => {
    const workspace = await requireWorkspace(tx, current, workspaceId, 'workspace.manage');
    const found = await findWorkspaceMember(tx, workspace.id, memberId);
    if (!found) throw notFound();
    if (found.role === role) return found;
    const [updated] = await tx
      .update(workspaceMembers)
      .set({ role })
      .where(eq(workspaceMembers.id, found.id))
      .returning();
    await recordAudit(tx, current, {
      action: 'workspace_member.role_changed',
      targetType: 'member',
      targetId: found.memberId,
      workspaceId: workspace.id,
      changedFields: ['role'],
    });
    return updated;
  });
}

export function removeWorkspaceMember(db: Db, actor: Actor, workspaceId: string, memberId: string) {
  return changeOrganization(db, actor, async (tx, current) => {
    const workspace = await requireWorkspace(tx, current, workspaceId, 'workspace.manage');
    const found = await findWorkspaceMember(tx, workspace.id, memberId);
    if (!found) throw notFound();
    await tx.delete(workspaceMembers).where(eq(workspaceMembers.id, found.id));
    await recordAudit(tx, current, {
      action: 'workspace_member.removed',
      targetType: 'member',
      targetId: found.memberId,
      workspaceId: workspace.id,
    });
  });
}
