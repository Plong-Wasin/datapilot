import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  organizationMembers,
  organizations,
  reports,
  workspaceMembers,
  workspaces,
} from '@datapilot/db';
import { createTestDatabase, type TestDatabase, unique } from '@datapilot/db/testing';
import { asc, eq } from 'drizzle-orm';
import { testApi } from './api.ts';

let database: TestDatabase;
let api: ReturnType<typeof testApi>;
beforeAll(async () => {
  database = await createTestDatabase();
  api = testApi(database);
});
afterAll(() => database?.drop());

type DataIds = {
  dataSourceId: string;
  resultId: string;
  discoveryId: string;
  feedbackId: string;
};
type Ids = {
  organizationId: string;
  workspaceId: string;
  memberId: string;
  invitationId: string;
  connectionId: string;
  conversationId: string;
  runId: string;
  /** A knowledge item of the workspace and its version, and one of the organization. */
  itemId: string;
  versionId: string;
  organizationItemId: string;
  organizationVersionId: string;
  reportId: string;
} & DataIds;

async function json<T>(response: Response): Promise<T> {
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

const dataSource = {
  name: 'Shop',
  type: 'postgresql',
  host: 'db.invalid',
  port: 5432,
  database: 'shop',
  user: 'reader',
  password: 'reader-password',
  modelSharing: 'schema_only',
};

/** An organization built through the API: an owner, a workspace, a colleague in it, an invite. */
async function tenant() {
  const owner = await api.signUp();
  const { cookie } = owner;
  const organization = await json<{ id: string }>(
    await api.send('POST', '/api/organizations', { cookie, body: { name: unique('org') } }),
  );
  const base = `/api/organizations/${organization.id}`;
  const workspace = await json<{ id: string }>(
    await api.send('POST', `${base}/workspaces`, { cookie, body: { name: 'Sales' } }),
  );

  /** Invites a new account and accepts, which is the only way into an organization. */
  const join = async () => {
    const person = await api.signUp();
    const { link } = await json<{ link: string }>(
      await api.send('POST', `${base}/invitations`, {
        cookie,
        body: { email: person.email, role: 'member' },
      }),
    );
    const token = new URL(link).hash.replace('#token=', '');
    await json(
      await api.send('POST', '/api/invitations/accept', {
        cookie: person.cookie,
        body: { token },
      }),
    );
    const members = await json<{ id: string; email: string }[]>(
      await api.send('GET', `${base}/members`, { cookie }),
    );
    const memberId = members.find((member) => member.email === person.email)?.id as string;
    return { ...person, memberId };
  };

  const colleague = await join();
  await json(
    await api.send('POST', `${base}/workspaces/${workspace.id}/members`, {
      cookie,
      body: { memberId: colleague.memberId, role: 'viewer' },
    }),
  );
  const invited = await json<{ invitation: { id: string } }>(
    await api.send('POST', `${base}/invitations`, {
      cookie,
      body: { email: `${unique('pending')}@test.local`, role: 'member' },
    }),
  );
  const source = await json<{ id: string }>(
    await api.send('POST', `${base}/workspaces/${workspace.id}/data-sources`, {
      cookie,
      body: dataSource,
    }),
  );
  const connection = await json<{ id: string }>(
    await api.send('POST', `${base}/provider-connections`, {
      cookie,
      body: { name: 'Models', provider: 'anthropic', apiKey: 'a-key-only-for-tests' },
    }),
  );
  const asked = await json<{ conversation: { id: string }; run: { id: string } }>(
    await api.send('POST', `${base}/workspaces/${workspace.id}/conversations`, {
      cookie,
      body: { question: 'How many?' },
    }),
  );
  const term = { type: 'term', title: 'Net sales', body: 'Sales less refunds.', save: 'submit' };
  const item = await json<{ id: string; versionId: string }>(
    await api.send('POST', `${base}/workspaces/${workspace.id}/knowledge`, { cookie, body: term }),
  );
  const organizationItem = await json<{ id: string; versionId: string }>(
    await api.send('POST', `${base}/knowledge`, { cookie, body: term }),
  );
  // A report of the owner's, put there directly: saving one needs an answered question.
  const [report] = await database.db
    .insert(reports)
    .values({
      organizationId: organization.id,
      workspaceId: workspace.id,
      authorUserId: owner.userId,
      title: 'Monthly',
      program: 'root = Stack([])',
    })
    .returning();
  const ids: Ids = {
    itemId: item.id,
    versionId: item.versionId,
    organizationItemId: organizationItem.id,
    organizationVersionId: organizationItem.versionId,
    reportId: report?.id as string,
    conversationId: asked.conversation.id,
    runId: asked.run.id,
    connectionId: connection.id,
    dataSourceId: source.id,
    resultId: crypto.randomUUID(),
    discoveryId: crypto.randomUUID(),
    feedbackId: crypto.randomUUID(),
    organizationId: organization.id,
    workspaceId: workspace.id,
    memberId: colleague.memberId,
    invitationId: invited.invitation.id,
  };
  return { owner, colleague, base, ids, join };
}

// Every route with an id in its path, with a body that would be valid.
const ORG = '/api/organizations/:organizationId';
const WS = `${ORG}/workspaces/:workspaceId`;
const SOURCE = `${WS}/data-sources/:dataSourceId`;
const read = { approvedVersionId: null, openVersion: null };
const wording = () => ({ title: 'Taken', body: 'Taken', save: 'approve' });
const changed = () => ({ ...wording(), read });
/** The knowledge routes, the same for the organization and for a workspace. */
const knowledge = (
  base: string,
): [method: string, path: string, body?: (ids: Ids) => unknown][] => {
  const item = `${base}/knowledge/:itemId`;
  const version = `${item}/versions/:versionId`;
  return [
    ['GET', `${base}/knowledge`],
    ['POST', `${base}/knowledge`, () => ({ ...wording(), type: 'term' })],
    ['GET', item],
    ['DELETE', item],
    ['POST', `${item}/versions`, changed],
    ['POST', `${version}/submit`],
    ['POST', `${version}/approve`, () => ({ approvedVersionId: null })],
    ['POST', `${version}/reject`, () => ({ note: 'No' })],
    ['POST', `${version}/restore`, () => ({ save: 'draft', read })],
    ['POST', `${item}/confirm`, () => ({ versionId: crypto.randomUUID(), repointedAt: {} })],
    ['POST', `${item}/deprecate`],
    ['POST', `${item}/reactivate`],
  ];
};
const routes: [method: string, path: string, body?: (ids: Ids) => unknown][] = [
  ...knowledge(ORG),
  ...knowledge(WS),
  ['GET', `${WS}/knowledge/versions/:versionId`],
  ['GET', `${WS}/knowledge/conflicts`],
  ['POST', `${SOURCE}/knowledge/confirm`, () => ({ repointedAt: null })],
  ['GET', `${WS}/runs/:runId/knowledge`],
  [
    'POST',
    `${WS}/runs/:runId/examples`,
    () => ({ type: 'query', title: 'Planted', body: 'Planted', save: 'submit' }),
  ],
  ['GET', `${WS}/runs/:runId/feedback`],
  ['PUT', `${WS}/runs/:runId/feedback`, () => ({ verdict: 'right' })],
  ['GET', `${WS}/answer-feedback`],
  ['POST', `${WS}/answer-feedback/:feedbackId/done`],
  ['GET', ORG],
  ['GET', `${ORG}/me`],
  ['PATCH', ORG, () => ({ name: 'Taken' })],
  ['DELETE', ORG],
  ['GET', `${ORG}/members`],
  ['PATCH', `${ORG}/members/:memberId`, () => ({ role: 'admin' })],
  ['DELETE', `${ORG}/members/:memberId`],
  ['GET', `${ORG}/invitations`],
  ['POST', `${ORG}/invitations`, () => ({ email: 'x@test.local', role: 'member' })],
  ['DELETE', `${ORG}/invitations/:invitationId`],
  ['GET', `${ORG}/workspaces`],
  ['POST', `${ORG}/workspaces`, () => ({ name: 'Planted' })],
  ['GET', `${ORG}/audit`],
  ['GET', WS],
  ['PATCH', WS, () => ({ name: 'Taken' })],
  ['GET', `${WS}/candidates`],
  ['GET', `${WS}/members`],
  ['POST', `${WS}/members`, (ids) => ({ memberId: ids.memberId, role: 'admin' })],
  ['PATCH', `${WS}/members/:memberId`, () => ({ role: 'admin' })],
  ['DELETE', `${WS}/members/:memberId`],
  ['GET', `${WS}/audit`],
  ['GET', `${WS}/data-sources`],
  ['POST', `${WS}/data-sources`, () => dataSource],
  ['POST', `${WS}/data-sources/test`, () => dataSource],
  ['GET', `${WS}/data-sources/sample`],
  ['POST', `${WS}/data-sources/sample`],
  ['GET', SOURCE],
  ['PATCH', SOURCE, () => ({ name: 'Taken' })],
  ['DELETE', SOURCE],
  ['POST', `${SOURCE}/test`],
  ['POST', `${SOURCE}/syncs`],
  ['GET', `${SOURCE}/syncs`],
  ['GET', `${SOURCE}/schema`],
  ['GET', `${SOURCE}/allowed-tables`],
  ['PUT', `${SOURCE}/allowed-tables`, () => ({ tables: [] })],
  ['GET', `${SOURCE}/discoveries`],
  ['POST', `${SOURCE}/discoveries`],
  ['GET', `${SOURCE}/discoveries/estimate`],
  ['POST', `${SOURCE}/discoveries/:discoveryId/cancel`],
  ['POST', `${SOURCE}/queries`, () => ({ sql: 'select 1' })],
  ['GET', `${SOURCE}/queries`],
  ['GET', `${WS}/query-results/:resultId`],
  ['GET', `${WS}/query-results/:resultId/csv`],
  ['GET', `${WS}/reports`],
  ['POST', `${WS}/reports`, (ids) => ({ runId: ids.runId, title: 'Planted' })],
  ['GET', `${WS}/reports/:reportId`],
  ['PATCH', `${WS}/reports/:reportId`, () => ({ title: 'Taken' })],
  ['DELETE', `${WS}/reports/:reportId`],
  ['POST', `${WS}/reports/:reportId/refresh`],
  ['GET', `${WS}/reports/:reportId/results/:resultId/csv`],
  ['GET', `${WS}/example-questions`],
  ['GET', `${WS}/conversations`],
  ['POST', `${WS}/conversations`, () => ({ question: 'Planted' })],
  ['GET', `${WS}/conversations/:conversationId`],
  ['PATCH', `${WS}/conversations/:conversationId`, () => ({ title: 'Taken' })],
  ['DELETE', `${WS}/conversations/:conversationId`],
  ['POST', `${WS}/conversations/:conversationId/messages`, () => ({ question: 'Planted' })],
  ['GET', `${WS}/runs/:runId`],
  ['GET', `${WS}/runs/:runId/queries`],
  ['GET', `${WS}/runs/:runId/events`],
  ['POST', `${WS}/runs/:runId/cancel`],
  ['GET', `${ORG}/provider-connections`],
  [
    'POST',
    `${ORG}/provider-connections`,
    () => ({ name: 'Planted', provider: 'anthropic', apiKey: 'a-key-only-for-tests' }),
  ],
  ['PATCH', `${ORG}/provider-connections/:connectionId`, () => ({ name: 'Taken' })],
  ['DELETE', `${ORG}/provider-connections/:connectionId`],
  ['GET', `${ORG}/model-choice`],
  ['PUT', `${ORG}/model-choice`, () => ({ entries: [] })],
  ['GET', `${WS}/model-choice`],
  ['PUT', `${WS}/model-choice`, () => ({ entries: [] })],
  ['POST', `${ORG}/model-test`, () => ({ connection: { platform: 'openai' }, model: 'm' })],
  ['POST', `${WS}/model-test`, () => ({ connection: { platform: 'openai' }, model: 'm' })],
  ['GET', `${WS}/current-model`],
  ['GET', `${ORG}/usage`],
  ['GET', `${WS}/usage`],
  [
    'PUT',
    `${ORG}/usage/prices`,
    () => ({
      provider: 'openai',
      model: 'm',
      inputPerMillion: 1,
      outputPerMillion: 1,
      currency: 'USD',
    }),
  ],
  ['DELETE', `${ORG}/usage/prices`, () => ({ provider: 'openai', model: 'm' })],
];

const fill = (path: string, ids: Ids) => {
  // Outside a workspace, a knowledge item is the organization's.
  const filled = path.startsWith(WS)
    ? ids
    : { ...ids, itemId: ids.organizationItemId, versionId: ids.organizationVersionId };
  return path.replace(/:(\w+)/g, (_, key: keyof Ids) => filled[key]);
};

async function statusOf(cookie: string, [method, path, body]: (typeof routes)[number], ids: Ids) {
  const response = await api.send(method, fill(path, ids), { cookie, body: body?.(ids) });
  return `${method} ${path} ${response.status}`;
}

/** What a refused request must not have changed. */
async function snapshot(organizationId: string) {
  const { db } = database;
  return [
    await db.select().from(organizations).where(eq(organizations.id, organizationId)),
    await db
      .select()
      .from(workspaces)
      .where(eq(workspaces.organizationId, organizationId))
      .orderBy(asc(workspaces.id)),
    await db
      .select()
      .from(organizationMembers)
      .where(eq(organizationMembers.organizationId, organizationId))
      .orderBy(asc(organizationMembers.id)),
    await db
      .select()
      .from(workspaceMembers)
      .where(eq(workspaceMembers.organizationId, organizationId))
      .orderBy(asc(workspaceMembers.id)),
    await db.select().from(reports).where(eq(reports.organizationId, organizationId)),
  ];
}

describe('ids from elsewhere answer 404 (T2)', () => {
  test('the table above covers every route with an id', () => {
    const served = api.app.routes
      .filter((route) => route.path.startsWith('/api/organizations/:'))
      .map((route) => `${route.method} ${route.path.replace(/\/$/, '')}`);
    expect(served.sort()).toEqual(routes.map(([method, path]) => `${method} ${path}`).sort());
  });

  test('another organization’s ids, on every route', async () => {
    const [mine, theirs] = [await tenant(), await tenant()];
    const before = await snapshot(theirs.ids.organizationId);
    for (const route of routes) {
      expect(await statusOf(mine.owner.cookie, route, theirs.ids)).toEndWith(' 404');
    }
    expect(await snapshot(theirs.ids.organizationId)).toEqual(before);
  });

  test('another organization’s ids under my own organization', async () => {
    const [mine, theirs] = [await tenant(), await tenant()];
    const before = await snapshot(theirs.ids.organizationId);
    const mixed = { ...theirs.ids, organizationId: mine.ids.organizationId };
    for (const route of routes.filter(([, path]) => path.replace(ORG, '').includes(':'))) {
      expect(await statusOf(mine.owner.cookie, route, mixed)).toEndWith(' 404');
    }
    expect(await snapshot(theirs.ids.organizationId)).toEqual(before);
  });

  test('a workspace the member cannot see, on every workspace route', async () => {
    const { ids, join } = await tenant();
    const outsider = await join();
    const before = await snapshot(ids.organizationId);
    for (const route of routes.filter(([, path]) => path.startsWith(WS))) {
      expect(await statusOf(outsider.cookie, route, ids)).toEndWith(' 404');
    }
    expect(await snapshot(ids.organizationId)).toEqual(before);
  });

  test('an id that is not a UUID', async () => {
    const { owner, base } = await tenant();
    for (const path of ['/api/organizations/1', `${base}/workspaces/nope`]) {
      expect((await api.send('GET', path, { cookie: owner.cookie })).status).toBe(404);
    }
  });
});

describe('updates cannot move a record to another tenant (T3)', () => {
  test('organization_id and workspace_id in a body are ignored', async () => {
    const [mine, theirs] = [await tenant(), await tenant()];
    const { ids, base, owner } = mine;
    const moved = {
      id: theirs.ids.organizationId,
      organizationId: theirs.ids.organizationId,
      organization_id: theirs.ids.organizationId,
      workspaceId: theirs.ids.workspaceId,
      workspace_id: theirs.ids.workspaceId,
    };
    const workspace = `${base}/workspaces/${ids.workspaceId}`;
    const updates: [string, object][] = [
      [base, { name: 'Renamed' }],
      [workspace, { name: 'Renamed' }],
      [`${base}/members/${ids.memberId}`, { role: 'admin' }],
      [`${workspace}/members/${ids.memberId}`, { role: 'analyst' }],
    ];
    const before = await snapshot(theirs.ids.organizationId);
    for (const [path, change] of updates) {
      await json(
        await api.send('PATCH', path, { cookie: owner.cookie, body: { ...moved, ...change } }),
      );
    }
    const [organization, spaces, members, spaceMembers] = await snapshot(ids.organizationId);
    expect(organization).toMatchObject([{ id: ids.organizationId, name: 'Renamed' }]);
    expect(spaces).toMatchObject([{ id: ids.workspaceId, name: 'Renamed' }]);
    expect(members).toContainEqual(expect.objectContaining({ id: ids.memberId, role: 'admin' }));
    expect(spaceMembers).toMatchObject([
      { workspaceId: ids.workspaceId, memberId: ids.memberId, role: 'analyst' },
    ]);
    expect(await snapshot(theirs.ids.organizationId)).toEqual(before);
  });
});

describe('a foreign member id in a body (T4)', () => {
  test('is not found', async () => {
    const [mine, theirs] = [await tenant(), await tenant()];
    const response = await api.send(
      'POST',
      `${mine.base}/workspaces/${mine.ids.workspaceId}/members`,
      { cookie: mine.owner.cookie, body: { memberId: theirs.ids.memberId, role: 'viewer' } },
    );
    expect(response.status).toBe(404);
  });
});

describe('a foreign workspace in an invitation body (T4)', () => {
  test('is not found, and nothing is sent', async () => {
    const [mine, theirs] = [await tenant(), await tenant()];
    const response = await api.send('POST', `${mine.base}/invitations`, {
      cookie: mine.owner.cookie,
      body: {
        email: `${unique('x')}@test.local`,
        role: 'member',
        workspace: { workspaceId: theirs.ids.workspaceId, role: 'admin' },
      },
    });
    expect(response.status).toBe(404);
  });
});

describe('what a person can read about themselves and an invitation', () => {
  test('a plain member reads their own id and roles, and can leave with it', async () => {
    const { base, ids, colleague } = await tenant();
    const me = await json<{ memberId: string; role: string; workspaces: unknown[] }>(
      await api.send('GET', `${base}/me`, { cookie: colleague.cookie }),
    );
    expect(me).toMatchObject({
      memberId: ids.memberId,
      role: 'member',
      workspaces: [{ workspaceId: ids.workspaceId, role: 'viewer' }],
    });
    const left = await api.send('DELETE', `${base}/members/${me.memberId}`, {
      cookie: colleague.cookie,
    });
    expect(left.status).toBe(200);
  });

  test('an invitation is previewed signed out, by a token in the body', async () => {
    const { base, ids, owner } = await tenant();
    const email = `${unique('guest')}@test.local`;
    const { link, replaced } = await json<{ link: string; replaced: boolean }>(
      await api.send('POST', `${base}/invitations`, {
        cookie: owner.cookie,
        body: {
          email,
          role: 'member',
          workspace: { workspaceId: ids.workspaceId, role: 'analyst' },
        },
      }),
    );
    expect(replaced).toBe(false);
    const token = new URL(link).hash.replace('#token=', '');
    const preview = await json(
      await api.send('POST', '/api/invitations/preview', { body: { token } }),
    );
    expect(preview).toMatchObject({
      role: 'member',
      email,
      workspace: { name: 'Sales', role: 'analyst' },
    });
    const unknown = await api.send('POST', '/api/invitations/preview', { body: { token: 'no' } });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: { code: 'INVITATION_INVALID' } });
  });
});

describe('knowledge over HTTP', () => {
  test('a refused save names the item and version in the way', async () => {
    const { base, ids, owner } = await tenant();
    const workspace = `${base}/workspaces/${ids.workspaceId}`;
    const response = await api.send('POST', `${workspace}/knowledge`, {
      cookie: owner.cookie,
      body: { type: 'term', title: 'NET SALES', body: '', save: 'draft' },
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      error: { code: 'KNOWLEDGE_CONFLICT', details: { itemId: ids.itemId } },
    });
  });

  test('a viewer reads the conflicts and overrides of a workspace', async () => {
    const { base, ids, owner, colleague } = await tenant();
    const workspace = `${base}/workspaces/${ids.workspaceId}`;
    for (const path of [`${base}/knowledge`, `${workspace}/knowledge`]) {
      await json(
        await api.send('POST', path, {
          cookie: owner.cookie,
          body: { type: 'term', title: 'Margin', body: '', save: 'approve' },
        }),
      );
    }
    expect(
      await json(
        await api.send('GET', `${workspace}/knowledge/conflicts`, { cookie: colleague.cookie }),
      ),
    ).toMatchObject({ conflicts: [], overrides: [{ overrides: { title: 'Margin' } }] });
  });

  test('a viewer reads what is approved and may not write', async () => {
    const { base, ids, owner, colleague } = await tenant();
    const workspace = `${base}/workspaces/${ids.workspaceId}`;
    await json(
      await api.send(
        'POST',
        `${workspace}/knowledge/${ids.itemId}/versions/${ids.versionId}/approve`,
        { cookie: owner.cookie, body: { approvedVersionId: null } },
      ),
    );
    const listed = await json<{ id: string }[]>(
      await api.send('GET', `${workspace}/knowledge?q=sales&type=term`, {
        cookie: colleague.cookie,
      }),
    );
    expect(listed.map((entry) => entry.id)).toEqual([ids.itemId]);
    const write = await api.send('POST', `${workspace}/knowledge`, {
      cookie: colleague.cookie,
      body: { type: 'term', title: 'Mine', body: '', save: 'draft' },
    });
    expect(write.status).toBe(403);
  });

  test('a version an answer cites is read by its id, once it may be read', async () => {
    const { base, ids, owner, colleague } = await tenant();
    const workspace = `${base}/workspaces/${ids.workspaceId}`;
    const cited = `${workspace}/knowledge/versions/${ids.versionId}`;
    // Not approved yet: a viewer does not see it.
    expect((await api.send('GET', cited, { cookie: colleague.cookie })).status).toBe(404);
    await json(
      await api.send(
        'POST',
        `${workspace}/knowledge/${ids.itemId}/versions/${ids.versionId}/approve`,
        { cookie: owner.cookie, body: { approvedVersionId: null } },
      ),
    );
    expect(await json(await api.send('GET', cited, { cookie: colleague.cookie }))).toMatchObject({
      itemId: ids.itemId,
      current: true,
      approvedAt: expect.any(String),
    });
  });
});

describe('within one organization', () => {
  test('a viewer sees their workspace and may not manage it', async () => {
    const { colleague, base, ids } = await tenant();
    const { cookie } = colleague;
    const workspace = `${base}/workspaces/${ids.workspaceId}`;
    const listed = await json<{ id: string }[]>(
      await api.send('GET', `${base}/workspaces`, { cookie }),
    );
    expect(listed.map((row) => row.id)).toEqual([ids.workspaceId]);
    for (const path of [`${workspace}/members`, `${workspace}/audit`, `${base}/audit`]) {
      expect((await api.send('GET', path, { cookie })).status).toBe(403);
    }
  });
});
