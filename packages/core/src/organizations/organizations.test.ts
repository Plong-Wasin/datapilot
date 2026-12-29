import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { OrganizationRole } from '@datapilot/contracts';
import { organizationMembers } from '@datapilot/db';
import {
  createMember,
  createOrganization,
  createTestDatabase,
  createUser,
  createWorkspace,
  createWorkspaceMember,
  type TestDatabase,
} from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import { loadActor } from '../access/load.ts';
import { listAudit } from '../audit/index.ts';
import {
  changeMemberRole,
  createOrganization as create,
  getMembership,
  removeMember,
} from './index.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

async function organization() {
  const { db } = database;
  const { id } = await createOrganization(db);
  const join = async (role: OrganizationRole) => {
    const member = await createMember(db, id, role);
    return loadActor(db, member.userId, id);
  };
  const roles = async () => {
    const rows = await db
      .select()
      .from(organizationMembers)
      .where(eq(organizationMembers.organizationId, id));
    return rows.map((row) => row.role).sort();
  };
  return { db, id, join, roles };
}

describe('organization roles (T5)', () => {
  test('the creator is the owner, and creating is audited', async () => {
    const { db } = database;
    const user = await createUser(db);
    const made = await create(db, user.id, { name: 'Acme' });
    const actor = await loadActor(db, user.id, made.id);
    expect(actor.organizationRole).toBe('owner');
    expect(await listAudit(db, actor)).toMatchObject([
      { action: 'organization.created', actorUserId: user.id, changedFields: ['name'] },
    ]);
  });

  test('nobody grants a role above their own', async () => {
    const { db, join } = await organization();
    await join('owner');
    const admin = await join('admin');
    const member = await join('member');
    for (const target of [member.memberId, admin.memberId]) {
      expect(changeMemberRole(db, admin, target, 'owner')).rejects.toMatchObject({ status: 403 });
    }
    expect(changeMemberRole(db, member, admin.memberId, 'member')).rejects.toMatchObject({
      status: 403,
    });
  });

  test('only an owner changes or removes an owner', async () => {
    const { db, join, roles } = await organization();
    const owner = await join('owner');
    await join('owner');
    const admin = await join('admin');
    await expect(changeMemberRole(db, admin, owner.memberId, 'member')).rejects.toMatchObject({
      status: 403,
    });
    await expect(removeMember(db, admin, owner.memberId)).rejects.toMatchObject({ status: 403 });
    expect(await roles()).toEqual(['admin', 'owner', 'owner']);
  });

  test('a foreign member id is not found (T4)', async () => {
    const { db, join } = await organization();
    const owner = await join('owner');
    const stranger = await (await organization()).join('member');
    await expect(changeMemberRole(db, owner, stranger.memberId, 'admin')).rejects.toMatchObject({
      status: 404,
    });
    await expect(removeMember(db, owner, stranger.memberId)).rejects.toMatchObject({
      status: 404,
    });
  });

  test('the last owner cannot leave or be demoted', async () => {
    const { db, join, roles } = await organization();
    const owner = await join('owner');
    await expect(removeMember(db, owner, owner.memberId)).rejects.toMatchObject({
      code: 'LAST_OWNER',
    });
    await expect(changeMemberRole(db, owner, owner.memberId, 'admin')).rejects.toMatchObject({
      code: 'LAST_OWNER',
    });
    expect(await roles()).toEqual(['owner']);
  });

  test('two owners demoting each other at once leave one owner', async () => {
    for (let round = 0; round < 5; round++) {
      const { db, join, roles } = await organization();
      const [first, second] = [await join('owner'), await join('owner')];
      const results = await Promise.allSettled([
        changeMemberRole(db, first, second.memberId, 'member'),
        changeMemberRole(db, second, first.memberId, 'member'),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(await roles()).toEqual(['member', 'owner']);
    }
  });

  test('two owners leaving at once leave one owner', async () => {
    const { db, join, roles } = await organization();
    const [first, second] = [await join('owner'), await join('owner')];
    const results = await Promise.allSettled([
      removeMember(db, first, first.memberId),
      removeMember(db, second, second.memberId),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await roles()).toEqual(['owner']);
  });
});

describe('one’s own membership', () => {
  test('gives every member their id, roles, and whom to ask', async () => {
    const { db, id, join } = await organization();
    const owner = await join('owner');
    const admin = await join('admin');
    const member = await join('member');
    const workspace = await createWorkspace(db, id);
    await createWorkspaceMember(db, {
      organizationId: id,
      workspaceId: workspace.id,
      memberId: member.memberId,
      role: 'analyst',
    });
    const me = await getMembership(db, await loadActor(db, member.userId, id));
    expect(me).toMatchObject({
      memberId: member.memberId,
      role: 'member',
      workspaces: [{ workspaceId: workspace.id, role: 'analyst' }],
    });
    expect(me.contacts).toHaveLength(2);
    expect((await getMembership(db, owner)).workspaces).toEqual([]);
    expect((await getMembership(db, admin)).role).toBe('admin');
  });
});
