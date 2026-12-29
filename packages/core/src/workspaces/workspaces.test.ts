import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  createMember,
  createOrganization,
  createTestDatabase,
  createWorkspace,
  type TestDatabase,
} from '@datapilot/db/testing';
import { can } from '../access/access.ts';
import { loadActor } from '../access/load.ts';
import { listAudit } from '../audit/index.ts';
import { addWorkspaceMember } from './index.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

describe('workspace membership', () => {
  test('an organization admin adding themselves to a workspace leaves an audit entry', async () => {
    const { db } = database;
    const organization = await createOrganization(db);
    const member = await createMember(db, organization.id, 'admin');
    const workspace = await createWorkspace(db, organization.id);
    const resource = { organizationId: organization.id, workspaceId: workspace.id };
    const admin = await loadActor(db, member.userId, organization.id);
    expect(can(admin, 'query.run', resource)).toBe(false);

    await addWorkspaceMember(db, admin, workspace.id, { memberId: member.id, role: 'admin' });

    expect(await listAudit(db, admin, workspace.id)).toMatchObject([
      {
        action: 'workspace_member.added',
        actorUserId: member.userId,
        targetId: member.id,
        workspaceId: workspace.id,
        changedFields: ['role'],
      },
    ]);
    const after = await loadActor(db, member.userId, organization.id);
    expect(can(after, 'query.run', resource)).toBe(true);
  });
});
