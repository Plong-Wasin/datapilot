import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createLogger } from '@datapilot/core';
import { organizationMembers } from '@datapilot/db';
import {
  createOrganization,
  createTestDatabase,
  createWorkspace,
  createWorkspaceMember,
  type TestDatabase,
} from '@datapilot/db/testing';
import { testApi } from '../../../test/api.ts';

const KEY = 'sk-api-SECRET-135792468';
const logged: string[] = [];
let database: TestDatabase;
let api: ReturnType<typeof testApi>;
beforeAll(async () => {
  database = await createTestDatabase();
  api = testApi(database, {
    logger: createLogger({ level: 'debug', write: (line) => logged.push(line) }),
  });
}, 60_000);
afterAll(() => database?.drop(), 60_000);

type Role = 'owner' | 'admin' | 'workspaceAdmin' | 'analyst' | 'viewer' | 'member' | 'outsider';
const ROLES: Role[] = [
  'owner',
  'admin',
  'workspaceAdmin',
  'analyst',
  'viewer',
  'member',
  'outsider',
];

async function tenant() {
  const { db } = database;
  const organization = await createOrganization(db);
  const workspace = await createWorkspace(db, organization.id);
  const cookies = {} as Record<Role, string>;
  for (const role of ROLES) {
    const person = await api.signUp();
    cookies[role] = person.cookie;
    if (role === 'outsider') {
      const other = await createOrganization(db);
      await db
        .insert(organizationMembers)
        .values({ organizationId: other.id, userId: person.userId, role: 'owner' });
      continue;
    }
    const [member] = await db
      .insert(organizationMembers)
      .values({
        organizationId: organization.id,
        userId: person.userId,
        role: role === 'owner' || role === 'admin' ? role : 'member',
      })
      .returning();
    const workspaceRole = { workspaceAdmin: 'admin', analyst: 'analyst', viewer: 'viewer' }[
      role as string
    ] as 'admin' | 'analyst' | 'viewer' | undefined;
    if (member && workspaceRole) {
      await createWorkspaceMember(db, {
        organizationId: organization.id,
        workspaceId: workspace.id,
        memberId: member.id,
        role: workspaceRole,
      });
    }
  }
  const base = `/api/organizations/${organization.id}`;
  return { base, workspace: `${base}/workspaces/${workspace.id}`, cookies, organization };
}

const connection = (name: string) => ({ name, provider: 'anthropic', apiKey: KEY });

async function create(at: Awaited<ReturnType<typeof tenant>>) {
  const response = await api.send('POST', `${at.base}/provider-connections`, {
    cookie: at.cookies.owner,
    body: connection('mine'),
  });
  expect(response.status).toBe(200);
  return ((await response.json()) as { id: string }).id;
}

const entries = (connectionId: string) => ({
  entries: [{ connection: { connectionId }, model: 'claude-sonnet-5-6' }],
});

test('who may read and change each setting', async () => {
  const at = await tenant();
  const id = await create(at);
  const organizationAdmins = [200, 200, 403, 403, 403, 403, 404];
  const workspaceAdmins = [200, 200, 200, 403, 403, 404, 404];
  type Row = [string, string, (role: Role) => Promise<unknown> | unknown, number[]];
  const table: Row[] = [
    ['GET', `${at.base}/provider-connections`, () => undefined, organizationAdmins],
    ['POST', `${at.base}/provider-connections`, (role) => connection(role), organizationAdmins],
    [
      'PATCH',
      `${at.base}/provider-connections/${id}`,
      (role) => ({ name: role }),
      organizationAdmins,
    ],
    // Each role that may delete gets a connection of its own to delete.
    ['DELETE', `${at.base}/provider-connections/:fresh`, () => undefined, organizationAdmins],
    ['GET', `${at.base}/model-choice`, () => undefined, organizationAdmins],
    ['PUT', `${at.base}/model-choice`, () => entries(id), organizationAdmins],
    ['PUT', `${at.base}/model-choice?task=title`, () => entries(id), organizationAdmins],
    ['GET', `${at.workspace}/model-choice`, () => undefined, workspaceAdmins],
    ['PUT', `${at.workspace}/model-choice?task=analysis`, () => entries(id), workspaceAdmins],
  ];
  for (const [method, path, body, expected] of table) {
    const statuses = [];
    for (const role of ROLES) {
      const target = path.includes(':fresh') ? path.replace(':fresh', await create(at)) : path;
      const response = await api.send(method, target, {
        cookie: at.cookies[role],
        body: await body(role),
      });
      statuses.push(response.status);
    }
    expect({ method, path, statuses }).toEqual({ method, path, statuses: expected });
  }
});

test('ids from another organization answer 404', async () => {
  const mine = await tenant();
  const theirs = await tenant();
  const myId = await create(mine);
  const theirId = await create(theirs);
  const theirWorkspace = theirs.workspace.split('/').at(-1);
  const calls: [string, string, unknown?][] = [
    ['PATCH', `${mine.base}/provider-connections/${theirId}`, { name: 'taken' }],
    ['DELETE', `${mine.base}/provider-connections/${theirId}`],
    ['PATCH', `${mine.base}/provider-connections/not-an-id`, { name: 'taken' }],
    ['PUT', `${mine.base}/model-choice`, entries(theirId)],
    ['PUT', `${mine.workspace}/model-choice`, entries(theirId)],
    ['GET', `${mine.base}/workspaces/${theirWorkspace}/model-choice`],
    ['PUT', `${mine.base}/workspaces/${theirWorkspace}/model-choice`, entries(myId)],
    ['GET', `${theirs.base}/provider-connections`],
    ['GET', `${theirs.base}/model-choice`],
  ];
  for (const [method, path, body] of calls) {
    const response = await api.send(method, path, { cookie: mine.cookies.owner, body });
    expect({ method, path, status: response.status }).toEqual({ method, path, status: 404 });
  }
});

describe('the key never comes back', () => {
  test('not in answers, refusals or the log', async () => {
    const at = await tenant();
    const id = await create(at);
    const cookie = at.cookies.owner;
    const connections = `${at.base}/provider-connections`;
    const responses = [
      await api.send('GET', connections, { cookie }),
      await api.send('POST', connections, { cookie, body: connection('again') }),
      await api.send('PATCH', `${connections}/${id}`, { cookie, body: { apiKey: KEY } }),
      // Refused: a bad body, and a server address for a provider that has none.
      await api.send('POST', connections, { cookie, body: { apiKey: KEY, provider: 'x' } }),
      await api.send('PATCH', `${connections}/${id}`, {
        cookie,
        body: { baseUrl: 'http://10.0.0.1', apiKey: KEY },
      }),
      await api.send('GET', `${at.workspace}/model-choice`, { cookie }),
    ];
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 422, 422, 200]);
    for (const response of responses) expect(await response.text()).not.toContain(KEY);
    expect(logged.join('\n')).not.toContain(KEY);
  });
});
