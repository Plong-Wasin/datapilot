import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createFakeAdapter, type FakeStep } from '@datapilot/ai/testing';
import type { StoredRunEvent } from '@datapilot/contracts';
import {
  type Announcer,
  createLogger,
  createRedisAnnouncer,
  DEFAULT_DATA_LIMITS,
  DEFAULT_RUN_LIMITS,
  executeRun,
  type RunDeps,
} from '@datapilot/core';
import { organizationMembers, workspaceMembers } from '@datapilot/db';
import {
  createMember,
  createOrganization,
  createTestDatabase,
  createWorkspace,
  createWorkspaceMember,
  type TestDatabase,
  testRedisUrl,
  unique,
} from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import { createApi } from '../src/app.ts';
import { createAuth } from '../src/auth/index.ts';

const APP_URL = 'http://app.test';
let database: TestDatabase;
let announcer: Announcer;
let auth: ReturnType<typeof createAuth>;
beforeAll(async () => {
  database = await createTestDatabase();
  announcer = createRedisAnnouncer(testRedisUrl(), { prefix: unique('datapilot-test') });
  auth = createAuth({
    db: database.db,
    secret: 'a-secret-that-is-only-for-tests-0123456789',
    appUrl: APP_URL,
  });
}, 60_000);
afterAll(async () => {
  announcer?.close();
  await database?.drop();
});

/** The API with these run services. A poll this slow means that only announcements wake. */
function api(using: Announcer = announcer, pollMs = 60_000) {
  const app = createApi({
    logger: createLogger({ write: () => {} }),
    checkDatabase: database.ping,
    checkRedis: async () => {},
    db: database.db,
    auth,
    appUrl: APP_URL,
    data: {
      db: database.db,
      keyring: { currentId: '1', keys: new Map([['1', Buffer.alloc(32, 7)]]) },
      network: async () => ({}),
      limits: DEFAULT_DATA_LIMITS,
    },
    syncQueue: { enqueue: async () => {} },
    runs: { announcer: using, enqueue: async () => {}, pollMs },
  });
  return (
    method: string,
    path: string,
    cookie: string,
    body?: unknown,
    headers: Record<string, string> = {},
    signal?: AbortSignal,
  ) =>
    app.handle(
      new Request(`${APP_URL}${path}`, {
        method,
        headers: {
          cookie,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      }),
    );
}

async function signUp() {
  const { headers, response } = await auth.api.signUpEmail({
    body: {
      email: `${unique('person')}@test.local`,
      password: 'correct-horse-battery',
      name: 'Person',
    },
    returnHeaders: true,
  });
  const cookie = headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  return { userId: response.user.id, cookie };
}

async function join(
  organizationId: string,
  workspaceId: string,
  role: 'admin' | 'analyst' | 'viewer',
  organizationRole: 'owner' | 'member' = 'member',
) {
  const person = await signUp();
  // The factory makes its own user, so the membership is moved to the signed-up one.
  const member = await createMember(database.db, organizationId, organizationRole);
  await database.db
    .update(organizationMembers)
    .set({ userId: person.userId })
    .where(eq(organizationMembers.id, member.id));
  await createWorkspaceMember(database.db, {
    organizationId,
    workspaceId,
    memberId: member.id,
    role,
  });
  return { ...person, memberId: member.id };
}

async function world() {
  const organization = await createOrganization(database.db);
  const workspace = await createWorkspace(database.db, organization.id);
  const analyst = await join(organization.id, workspace.id, 'analyst');
  const base = `/api/organizations/${organization.id}/workspaces/${workspace.id}`;
  return { organization, workspace, analyst, base };
}

async function start(send: ReturnType<typeof api>, at: Awaited<ReturnType<typeof world>>) {
  const response = await send('POST', `${at.base}/conversations`, at.analyst.cookie, {
    question: 'How many orders?',
  });
  expect(response.status).toBe(200);
  const { conversation, run } = (await response.json()) as {
    conversation: { id: string };
    run: { id: string; status: string };
  };
  expect(run.status).toBe('queued');
  return { conversationId: conversation.id, runId: run.id };
}

/** Runs it as the worker would, on a model that plays these steps. */
function work(runId: string, steps: FakeStep[], using: Announcer = announcer) {
  const fake = createFakeAdapter([{ steps }]);
  const deps: RunDeps = {
    db: database.db,
    announcer: using,
    logger: createLogger({ write: () => {} }),
    models: async () => ({ adapter: fake.adapter, used: () => undefined }),
    tools: [],
    systemPrompt: () => 'test',
    limits: { ...DEFAULT_RUN_LIMITS, textBatchChars: 1, heartbeatMs: 50 },
  };
  return executeRun(deps, runId);
}

const spoken = (count: number): FakeStep[] =>
  Array.from({ length: count }, (_, i) => [{ delayMs: 3 }, { text: `${i} ` }]).flat();

/** Reads events off a stream until `enough` of them or its end, then drops the connection. */
async function read(response: Response, enough = Number.POSITIVE_INFINITY) {
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('text/event-stream');
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const events: StoredRunEvent[] = [];
  let buffer = '';
  while (events.length < enough) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      const [id, data] = frame.split('\n');
      if (!id?.startsWith('id: ') || events.length >= enough) continue;
      const event = JSON.parse(data?.slice('data: '.length) ?? '') as StoredRunEvent;
      expect(event.seq).toBe(Number(id.slice(4)));
      events.push(event);
    }
  }
  await reader.cancel();
  return events;
}

test('a stream dropped at any event and reopened gives every event once, in order', async () => {
  const at = await world();
  const send = api();
  const words = 6;
  // attempt.started, the words, run.completed
  const total = words + 2;
  for (let drop = 1; drop < total; drop++) {
    const { runId } = await start(send, at);
    const path = `${at.base}/runs/${runId}/events`;
    // Follow first, so that the drop and the reconnect race with the run that is writing.
    const first = await send('GET', path, at.analyst.cookie);
    const working = work(runId, spoken(words));
    const before = await read(first, drop);
    const rest = await read(
      await send('GET', path, at.analyst.cookie, undefined, {
        'last-event-id': String(before.at(-1)?.seq),
      }),
    );
    await working;
    const seqs = [...before, ...rest].map((event) => event.seq);
    expect(seqs).toEqual(Array.from({ length: total }, (_, i) => i + 1));
    expect(rest.at(-1)?.event.type).toBe('run.completed');
  }
}, 30_000);

test('a dropped stream stops listening', async () => {
  const at = await world();
  let listening = 0;
  const counted: Announcer = {
    ...announcer,
    subscribe: async (runId, wake) => {
      const unsubscribe = await announcer.subscribe(runId, wake);
      listening++;
      return () => {
        listening--;
        unsubscribe();
      };
    },
  };
  const send = api(counted);
  const { runId } = await start(send, at);
  await work(runId, spoken(3));
  await read(await send('GET', `${at.base}/runs/${runId}/events`, at.analyst.cookie), 1);
  await Bun.sleep(50);
  expect(listening).toBe(0);
});

test('events written between listening and replaying are not lost', async () => {
  const at = await world();
  const { runId } = await start(api(), at);
  // The whole run happens inside `subscribe`, so none of it is announced to this follower.
  const late: Announcer = {
    ...announcer,
    subscribe: async () => {
      await work(runId, spoken(3));
      return () => {};
    },
  };
  const events = await read(
    await api(late)('GET', `${at.base}/runs/${runId}/events`, at.analyst.cookie),
  );
  expect(events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5]);
});

test('with Redis down, events come by polling', async () => {
  const at = await world();
  const down = createRedisAnnouncer('redis://127.0.0.1:1');
  try {
    const send = api(down, 20);
    const { runId } = await start(send, at);
    const response = await send('GET', `${at.base}/runs/${runId}/events`, at.analyst.cookie);
    const working = work(runId, spoken(3), down);
    expect((await read(response)).map((event) => event.seq)).toEqual([1, 2, 3, 4, 5]);
    await working;
  } finally {
    down.close();
  }
});

test('cancel over HTTP ends the run and its stream', async () => {
  const at = await world();
  const send = api();
  const { runId } = await start(send, at);
  const response = await send('GET', `${at.base}/runs/${runId}/events`, at.analyst.cookie);
  const cancelled = await send('POST', `${at.base}/runs/${runId}/cancel`, at.analyst.cookie);
  expect(await cancelled.json()).toMatchObject({ status: 'cancelled' });
  expect((await read(response)).map((event) => event.event.type)).toEqual(['run.cancelled']);
});

test('an open stream ends when access is removed', async () => {
  const at = await world();
  const send = api(announcer, 20);
  const { runId } = await start(send, at);
  const response = await send('GET', `${at.base}/runs/${runId}/events`, at.analyst.cookie);
  const reading = read(response);
  await database.db
    .delete(workspaceMembers)
    .where(eq(workspaceMembers.memberId, at.analyst.memberId));
  expect(await reading).toEqual([]);
});

test('another member, workspace or organization gets 404 for conversation, run and stream', async () => {
  const at = await world();
  const send = api();
  const { conversationId, runId } = await start(send, at);

  const elsewhere = await createWorkspace(database.db, at.organization.id);
  const member = await join(at.organization.id, at.workspace.id, 'analyst');
  const admin = await join(at.organization.id, at.workspace.id, 'admin');
  const owner = await join(at.organization.id, at.workspace.id, 'admin', 'owner');
  const outsider = await world();
  await createWorkspaceMember(database.db, {
    organizationId: at.organization.id,
    workspaceId: elsewhere.id,
    memberId: at.analyst.memberId,
    role: 'analyst',
  });

  const routes = (base: string) =>
    [
      ['GET', `${base}/conversations/${conversationId}`],
      ['POST', `${base}/conversations/${conversationId}/messages`],
      ['GET', `${base}/runs/${runId}`],
      ['GET', `${base}/runs/${runId}/events`],
      ['POST', `${base}/runs/${runId}/cancel`],
    ] as const;
  const otherBase = `/api/organizations/${at.organization.id}/workspaces/${elsewhere.id}`;
  const attempts = [
    { cookie: member.cookie, base: at.base },
    { cookie: admin.cookie, base: at.base },
    { cookie: owner.cookie, base: at.base },
    // The author, through another of their workspaces.
    { cookie: at.analyst.cookie, base: otherBase },
    // Another organization, through its own path and through this one.
    { cookie: outsider.analyst.cookie, base: outsider.base },
    { cookie: outsider.analyst.cookie, base: at.base },
  ];
  for (const { cookie, base } of attempts) {
    for (const [method, path] of routes(base)) {
      const body = path.endsWith('/messages') ? { question: 'mine now' } : undefined;
      const response = await send(method, path, cookie, body);
      expect([method, path, response.status]).toEqual([method, path, 404]);
    }
    const list = await send('GET', `${base}/conversations`, cookie);
    if (list.status === 200) expect(await list.json()).toEqual([]);
    else expect(list.status).toBe(404);
  }

  const mine = await send('GET', `${at.base}/conversations/${conversationId}`, at.analyst.cookie);
  expect(await mine.json()).toMatchObject({ runs: [{ id: runId, status: 'queued' }] });
  const viewer = await join(at.organization.id, at.workspace.id, 'viewer');
  const refused = await send('POST', `${at.base}/conversations`, viewer.cookie, { question: 'q' });
  expect(refused.status).toBe(403);
});
