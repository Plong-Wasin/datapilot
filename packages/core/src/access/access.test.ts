import { describe, expect, test } from 'bun:test';
import { PERMISSIONS, type Permission } from '@datapilot/contracts';
import { type Actor, can } from './access.ts';

const ORG = 'org-1';
const WS = 'ws-1';

const actor = (
  organizationRole: Actor['organizationRole'],
  workspaceRole?: 'admin' | 'analyst' | 'viewer',
): Actor => ({
  userId: 'user-1',
  organizationId: ORG,
  memberId: 'member-1',
  organizationRole,
  workspaceRoles: new Map(workspaceRole ? [[WS, workspaceRole]] : []),
});

const actors = {
  'organization owner': actor('owner'),
  'organization admin': actor('admin'),
  'workspace admin': actor('member', 'admin'),
  analyst: actor('member', 'analyst'),
  viewer: actor('member', 'viewer'),
};

// Copied from the specification's table: owner, organization admin, workspace admin, analyst, viewer.
const TABLE: Record<Permission, string> = {
  'organization.manage': 'y----',
  'organization.members': 'yy---',
  'workspace.create': 'yy---',
  'workspace.manage': 'yyy--',
  'datasource.manage': 'y-y--',
  'query.run': 'y-yy-',
  'knowledge.view': 'y-yyy',
  'knowledge.write': 'y-yy-',
  'knowledge.approve': 'y-y--',
  'audit.view': 'yyy--',
  'report.view': 'y-yyy',
  'report.write': 'y-yy-',
  'usage.view': 'yyy--',
  'usage.price': 'yy---',
};

const cases = PERMISSIONS.flatMap((permission) =>
  Object.entries(actors).map(
    ([role, who], column) => [role, permission, who, TABLE[permission][column] === 'y'] as const,
  ),
);

describe('can', () => {
  test.each(cases)('%s, %s', (_, permission, who, expected) => {
    expect(can(who, permission, { organizationId: ORG, workspaceId: WS })).toBe(expected);
  });

  test('refuses every role on another organization', () => {
    for (const who of Object.values(actors)) {
      for (const permission of PERMISSIONS) {
        expect(can(who, permission, { organizationId: 'org-2', workspaceId: WS })).toBe(false);
      }
    }
  });

  test('gives a workspace role nothing in another workspace', () => {
    for (const who of [actors['workspace admin'], actors.analyst, actors.viewer]) {
      for (const permission of PERMISSIONS) {
        expect(can(who, permission, { organizationId: ORG, workspaceId: 'ws-2' })).toBe(false);
      }
    }
  });

  test('lets an organization admin approve organization-scope knowledge only (K3)', () => {
    const resource = { organizationId: ORG };
    expect(can(actors['organization admin'], 'knowledge.approve', resource)).toBe(true);
    expect(can(actors['workspace admin'], 'knowledge.approve', resource)).toBe(false);
  });

  test('lets everyone with a workspace role read organization knowledge', () => {
    const resource = { organizationId: ORG };
    for (const who of Object.values(actors)) {
      expect(can(who, 'knowledge.view', resource)).toBe(true);
    }
    expect(can(actor('member'), 'knowledge.view', resource)).toBe(false);
  });

  test('lets an organization owner or admin write and approve organization knowledge (K3)', () => {
    const resource = { organizationId: ORG };
    for (const permission of ['knowledge.write', 'knowledge.approve'] as const) {
      expect(can(actors['organization owner'], permission, resource)).toBe(true);
      expect(can(actors['organization admin'], permission, resource)).toBe(true);
      for (const who of [actors['workspace admin'], actors.analyst, actors.viewer]) {
        expect(can(who, permission, resource)).toBe(false);
      }
    }
  });
});
