import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { OrganizationRole } from '@datapilot/contracts';
import { invitations, organizationMembers } from '@datapilot/db';
import {
  createMember,
  createOrganization,
  createTestDatabase,
  createUser,
  type TestDatabase,
  unique,
} from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import { loadActor } from '../access/load.ts';
import { listAudit } from '../audit/index.ts';
import { changeMemberRole } from '../organizations/index.ts';
import { acceptInvitation, createInvitation, revokeInvitation } from './index.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

async function setup(role: OrganizationRole = 'member') {
  const { db } = database;
  const organization = await createOrganization(db);
  const owner = await createMember(db, organization.id, 'owner');
  const actor = await loadActor(db, owner.userId, organization.id);
  const email = `${unique('invitee')}@test.local`;
  const account = await createUser(db, { email });
  const sent = await createInvitation(db, actor, { email, role });
  return { db, organization, actor, email, account, ...sent };
}

const invalid = { status: 404, code: 'INVITATION_INVALID' };

describe('invitations (T6)', () => {
  test('stores only a hash of the token, and audits without it', async () => {
    const { db, actor, token, invitation } = await setup();
    const [stored] = await db.select().from(invitations).where(eq(invitations.id, invitation.id));
    expect(JSON.stringify(stored)).not.toContain(token);
    expect(stored?.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
    expect(invitation).not.toHaveProperty('tokenHash');
    expect(JSON.stringify(await listAudit(db, actor))).not.toContain(token);
  });

  test('is accepted by the invited email, whatever its case', async () => {
    const { db, actor, organization } = await setup();
    const account = await createUser(db, { email: `${unique('Mixed')}@Test.Local` });
    const { token } = await createInvitation(db, actor, {
      email: account.email.toUpperCase(),
      role: 'admin',
    });
    expect(await acceptInvitation(db, account.id, token)).toEqual({
      organizationId: organization.id,
      role: 'admin',
    });
  });

  test('cannot be used twice', async () => {
    const { db, account, token } = await setup();
    await acceptInvitation(db, account.id, token);
    await expect(acceptInvitation(db, account.id, token)).rejects.toMatchObject(invalid);
  });

  test('is accepted once when two requests race', async () => {
    const { db, account, token } = await setup();
    const results = await Promise.allSettled([
      acceptInvitation(db, account.id, token),
      acceptInvitation(db, account.id, token),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  test('expires', async () => {
    const { db, account, token, invitation } = await setup();
    await db
      .update(invitations)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(invitations.id, invitation.id));
    await expect(acceptInvitation(db, account.id, token)).rejects.toMatchObject(invalid);
  });

  test('refuses an account with another email, and stays open', async () => {
    const { db, account, token } = await setup();
    const other = await createUser(db);
    await expect(acceptInvitation(db, other.id, token)).rejects.toMatchObject({
      status: 403,
      code: 'INVITATION_WRONG_EMAIL',
    });
    await acceptInvitation(db, account.id, token);
  });

  test('is closed by revoking it or by inviting the same email again', async () => {
    const { db, actor, account, email, token } = await setup();
    const again = await createInvitation(db, actor, { email, role: 'member' });
    await expect(acceptInvitation(db, account.id, token)).rejects.toMatchObject(invalid);
    await revokeInvitation(db, actor, again.invitation.id);
    await expect(acceptInvitation(db, account.id, again.token)).rejects.toMatchObject(invalid);
  });

  test('does not outlive its inviter’s right to grant the role', async () => {
    const { db, organization, actor } = await setup();
    const admin = await createMember(db, organization.id, 'admin');
    const account = await createUser(db);
    const { token } = await createInvitation(
      db,
      await loadActor(db, admin.userId, organization.id),
      { email: account.email, role: 'admin' },
    );
    await changeMemberRole(db, actor, admin.id, 'member');
    await expect(acceptInvitation(db, account.id, token)).rejects.toMatchObject(invalid);
  });

  test('cannot grant above the inviter’s own role (T5)', async () => {
    const { db, organization } = await setup();
    const admin = await createMember(db, organization.id, 'admin');
    const actor = await loadActor(db, admin.userId, organization.id);
    await expect(
      createInvitation(db, actor, { email: 'boss@test.local', role: 'owner' }),
    ).rejects.toMatchObject({ status: 403 });
  });

  test('never changes the role of someone already a member', async () => {
    const { db, actor, account, token, organization } = await setup('admin');
    await db
      .insert(organizationMembers)
      .values({ organizationId: organization.id, userId: account.id, role: 'member' });
    await expect(acceptInvitation(db, account.id, token)).rejects.toMatchObject({ status: 409 });
    await expect(
      createInvitation(db, actor, { email: account.email, role: 'owner' }),
    ).rejects.toMatchObject({ status: 409 });
  });
});
