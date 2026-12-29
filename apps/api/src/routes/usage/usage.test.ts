import { afterAll, beforeAll, expect, test } from 'bun:test';
import { recordUsage } from '@datapilot/core';
import { organizationMembers } from '@datapilot/db';
import {
  createOrganization,
  createTestDatabase,
  createWorkspace,
  createWorkspaceMember,
  type TestDatabase,
} from '@datapilot/db/testing';
import { testApi } from '../../../test/api.ts';

let database: TestDatabase;
let api: ReturnType<typeof testApi>;
beforeAll(async () => {
  database = await createTestDatabase();
  api = testApi(database);
}, 60_000);
afterAll(() => database?.drop(), 60_000);

const PRICE = {
  provider: 'anthropic',
  model: 'm1',
  inputPerMillion: 2,
  outputPerMillion: 4,
  currency: 'usd',
};

async function tenant() {
  const { db } = database;
  const organization = await createOrganization(db);
  const workspace = await createWorkspace(db, organization.id);
  const person = async (
    organizationRole: 'owner' | 'admin' | 'member',
    role?: 'admin' | 'analyst' | 'viewer',
  ) => {
    const { userId, cookie } = await api.signUp();
    const [member] = await db
      .insert(organizationMembers)
      .values({ organizationId: organization.id, userId, role: organizationRole })
      .returning();
    if (member && role) {
      await createWorkspaceMember(db, {
        organizationId: organization.id,
        workspaceId: workspace.id,
        memberId: member.id,
        role,
      });
    }
    return { userId, cookie };
  };
  const base = `/api/organizations/${organization.id}`;
  return {
    organizationId: organization.id,
    workspaceId: workspace.id,
    base,
    own: `${base}/workspaces/${workspace.id}/usage`,
    owner: await person('owner'),
    admin: await person('admin'),
    workspaceAdmin: await person('member', 'admin'),
    analyst: await person('member', 'analyst'),
    viewer: await person('member', 'viewer'),
    member: await person('member'),
  };
}

test('each role gets its own answer, and another organization’s owner a 404 (D-6, D-7)', async () => {
  const [mine, theirs] = [await tenant(), await tenant()];
  const roles = ['owner', 'admin', 'workspaceAdmin', 'analyst', 'viewer', 'member'] as const;
  const statuses = async (method: string, path: string, body?: unknown) => {
    const found = [];
    for (const role of roles) {
      const { cookie } = mine[role];
      found.push((await api.send(method, path, { cookie, body })).status);
    }
    found.push((await api.send(method, path, { cookie: theirs.owner.cookie, body })).status);
    return found;
  };
  const whole = `${mine.base}/usage`;
  const prices = `${mine.base}/usage/prices`;
  expect(await statuses('GET', whole)).toEqual([200, 200, 403, 403, 403, 403, 404]);
  expect(await statuses('GET', mine.own)).toEqual([200, 200, 200, 403, 403, 404, 404]);
  expect(await statuses('PUT', prices, PRICE)).toEqual([200, 200, 403, 403, 403, 403, 404]);
  expect(await statuses('DELETE', prices, PRICE)).toEqual([200, 200, 403, 403, 403, 403, 404]);
});

test('a month is read with its price; a bad month or currency is refused', async () => {
  const at = await tenant();
  const { cookie } = at.owner;
  await recordUsage(database.db, {
    organizationId: at.organizationId,
    workspaceId: at.workspaceId,
    userId: at.analyst.userId,
    kind: 'run',
    sourceId: crypto.randomUUID(),
    provider: 'anthropic',
    model: 'm1',
    inputTokens: 500_000,
    outputTokens: 250_000,
    at: new Date('2026-02-10T00:00:00Z'),
  });
  const prices = `${at.base}/usage/prices`;
  expect((await api.send('PUT', prices, { cookie, body: PRICE })).status).toBe(200);
  const read = await api.send('GET', `${at.base}/usage?month=2026-02`, { cookie });
  expect(await read.json()).toMatchObject({
    month: '2026-02',
    totals: { costs: [{ currency: 'USD', amount: 2 }] },
  });
  const badMonth = await api.send('GET', `${at.base}/usage?month=2026-13`, { cookie });
  expect(badMonth.status).toBe(422);
  const body = { ...PRICE, currency: 'ZZQ' };
  expect((await api.send('PUT', prices, { cookie, body })).status).toBe(422);
});
