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
import {
  addWorkspaceMember,
  getWorkspace,
  createWorkspace as openWorkspace,
  updateWorkspace,
} from './index.ts';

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

describe('workspace time zone', () => {
  async function setup() {
    const { db } = database;
    const organization = await createOrganization(db);
    const owner = await createMember(db, organization.id, 'owner');
    const actor = () => loadActor(db, owner.userId, organization.id);
    return { db, organization, actor };
  }

  test('is what the creator gave, in the spelling of the runtime, and UTC without one', async () => {
    const { db, actor } = await setup();
    const given = await openWorkspace(db, await actor(), {
      name: 'Sales',
      timeZone: 'asia/bangkok',
    });
    expect(given.timeZone).toBe('Asia/Bangkok');
    // An older name that some browsers still report.
    const old = await openWorkspace(db, await actor(), { name: 'Ops', timeZone: 'Asia/Calcutta' });
    expect(old.timeZone).toBe('Asia/Calcutta');
    expect((await openWorkspace(db, await actor(), { name: 'Plain' })).timeZone).toBe('UTC');
    // A computer without a place reports one of these.
    for (const [timeZone, stored] of [
      ['Etc/GMT-7', 'Etc/GMT-7'],
      ['Etc/UTC', 'UTC'],
      ['GMT', 'UTC'],
    ] as const) {
      const made = await openWorkspace(db, await actor(), { name: timeZone, timeZone });
      expect(made.timeZone).toBe(stored);
    }
  });

  test('that is unknown is refused, on a new workspace and on a change', async () => {
    const { db, actor } = await setup();
    const made = await openWorkspace(db, await actor(), { name: 'Sales' });
    for (const timeZone of ['Mars/Olympus', '+07:00', '', 'US/Eastern', 'ROC']) {
      await expect(
        openWorkspace(db, await actor(), { name: 'No', timeZone }),
      ).rejects.toMatchObject({ status: 422, code: 'UNKNOWN_TIME_ZONE' });
      await expect(updateWorkspace(db, await actor(), made.id, { timeZone })).rejects.toMatchObject(
        { status: 422, code: 'UNKNOWN_TIME_ZONE' },
      );
    }
    expect((await getWorkspace(db, await actor(), made.id)).timeZone).toBe('UTC');
  });

  test('is changed by a workspace admin, not by an analyst, and the change is audited', async () => {
    const { db, organization, actor } = await setup();
    const workspace = await createWorkspace(db, organization.id);
    const person = async (role: 'admin' | 'analyst') => {
      const member = await createMember(db, organization.id);
      await addWorkspaceMember(db, await actor(), workspace.id, { memberId: member.id, role });
      return loadActor(db, member.userId, organization.id);
    };
    const [admin, analyst] = [await person('admin'), await person('analyst')];

    await expect(
      updateWorkspace(db, analyst, workspace.id, { timeZone: 'Asia/Bangkok' }),
    ).rejects.toMatchObject({ status: 403 });
    const changed = await updateWorkspace(db, admin, workspace.id, { timeZone: 'Asia/Bangkok' });
    expect(changed).toMatchObject({ timeZone: 'Asia/Bangkok', name: workspace.name });
    // The same zone again changes nothing, so there is nothing to record.
    await updateWorkspace(db, admin, workspace.id, { timeZone: 'Asia/Bangkok' });

    const entries = (await listAudit(db, admin, workspace.id)).filter(
      (entry) => entry.action === 'workspace.time_zone_changed',
    );
    expect(entries).toMatchObject([
      { actorUserId: admin.userId, targetId: workspace.id, changedFields: ['timeZone'] },
    ]);
  });
});
