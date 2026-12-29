import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { auditEntries, workspaceMembers } from '@datapilot/db';
import {
  createMember,
  createOrganization,
  createTestDatabase,
  createWorkspace,
  createWorkspaceMember,
  type TestDatabase,
} from '@datapilot/db/testing';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

async function twoOrganizations() {
  const { db } = database;
  const [mine, theirs] = [await createOrganization(db), await createOrganization(db)];
  return {
    db,
    mine,
    theirs,
    member: await createMember(db, mine.id),
    theirMember: await createMember(db, theirs.id),
    workspace: await createWorkspace(db, mine.id),
  };
}

// PostgreSQL's own error: 23503 is a foreign key violation.
const refusal = async (write: Promise<unknown>) => {
  const error = await write.then(
    () => undefined,
    (failure: { cause?: { code?: string; constraint?: string } }) => failure,
  );
  return error?.cause;
};

describe('the database refuses a workspace child row naming another organization (T1)', () => {
  test('workspace member under the wrong organization', async () => {
    const { db, theirs, theirMember, workspace } = await twoOrganizations();
    const write = createWorkspaceMember(db, {
      organizationId: theirs.id,
      workspaceId: workspace.id,
      memberId: theirMember.id,
      role: 'viewer',
    });
    expect(await refusal(write)).toMatchObject({
      code: '23503',
      constraint: 'workspace_members_workspace_fk',
    });
  });

  test('workspace member who belongs to another organization', async () => {
    const { db, mine, theirMember, workspace } = await twoOrganizations();
    const write = db.insert(workspaceMembers).values({
      organizationId: mine.id,
      workspaceId: workspace.id,
      memberId: theirMember.id,
      role: 'viewer',
    });
    expect(await refusal(write)).toMatchObject({
      code: '23503',
      constraint: 'workspace_members_member_fk',
    });
  });

  test('audit entry under the wrong organization', async () => {
    const { db, theirs, workspace } = await twoOrganizations();
    const write = db.insert(auditEntries).values({
      organizationId: theirs.id,
      workspaceId: workspace.id,
      actorUserId: 'someone',
      action: 'workspace.renamed',
      targetType: 'workspace',
      targetId: workspace.id,
      changedFields: [],
    });
    expect(await refusal(write)).toMatchObject({
      code: '23503',
      constraint: 'audit_entries_workspace_fk',
    });
  });
});
