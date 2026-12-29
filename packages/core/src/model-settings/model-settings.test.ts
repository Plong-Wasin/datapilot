import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import type { ModelChoiceEntry } from '@datapilot/contracts';
import { auditEntries, providerConnections } from '@datapilot/db';
import {
  createProviderConnection as createConnectionRow,
  createMember,
  createModelChoice,
  createOrganization,
  createTestDatabase,
  createWorkspace,
  createWorkspaceMember,
  type TestDatabase,
} from '@datapilot/db/testing';
import { chat, EventType, type StreamChunk } from '@tanstack/ai';
import { eq } from 'drizzle-orm';
import { stubProvider } from '../../../ai/test/stubs.ts';
import { loadActor } from '../access/load.ts';
import { decryptSecret } from '../secrets/index.ts';
import {
  createProviderConnection,
  deleteProviderConnection,
  getOrganizationModelChoice,
  getWorkspaceModelChoice,
  keyContext,
  listProviderConnections,
  type ModelDeps,
  modelsForRun,
  setModelChoice,
  updateProviderConnection,
} from './index.ts';

const KEY = 'sk-core-SECRET-987654321';
const ollama = stubProvider('ollama');
let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
}, 60_000);
afterAll(async () => {
  ollama.stop();
  await database?.drop();
}, 60_000);

const deps = (more: Partial<ModelDeps> = {}): ModelDeps => ({
  db: database.db,
  keyring: { currentId: '1', keys: new Map([['1', Buffer.alloc(32, 3)]]) },
  network: async () => ({ allow: ['127.0.0.1/32'] }),
  platform: {},
  ...more,
});

async function tenant() {
  const organization = await createOrganization(database.db);
  const workspace = await createWorkspace(database.db, organization.id);
  const owner = await createMember(database.db, organization.id, 'owner');
  const analyst = await createMember(database.db, organization.id);
  await createWorkspaceMember(database.db, {
    organizationId: organization.id,
    workspaceId: workspace.id,
    memberId: analyst.id,
    role: 'analyst',
  });
  return {
    organizationId: organization.id,
    workspaceId: workspace.id,
    owner: await loadActor(database.db, owner.userId, organization.id),
    analyst: await loadActor(database.db, analyst.userId, organization.id),
  };
}

const local = (name: string, apiKey: string | undefined = KEY) => ({
  name,
  provider: 'ollama' as const,
  baseUrl: ollama.url,
  apiKey,
});

const chosen = (connectionId: string, model: string): ModelChoiceEntry => ({
  connection: { connectionId },
  model,
});

async function ask(run: Awaited<ReturnType<typeof modelsForRun>>) {
  const events: StreamChunk[] = [];
  for await (const event of chat({
    adapter: run.adapter,
    threadId: 'thread',
    messages: [{ role: 'user', content: 'Hi' }],
  })) {
    events.push(event);
  }
  return {
    events,
    error: (events.find((event) => event.type === EventType.RUN_ERROR) as { code?: string })?.code,
  };
}

const row = async (id: string) => {
  const [found] = await database.db
    .select()
    .from(providerConnections)
    .where(eq(providerConnections.id, id));
  if (!found) throw new Error('no connection');
  return found;
};

describe('provider keys', () => {
  test('no response, log line, stored row or error contains a key', async () => {
    const at = await tenant();
    const logged: unknown[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      spyOn(console, name).mockImplementation((...line) => {
        logged.push(line);
      }),
    );
    try {
      const created = await createProviderConnection(deps(), at.owner, local('local'));
      await setModelChoice(deps(), at.owner, {}, [chosen(created.id, 'llama')]);
      ollama.play({ kind: 'text' });
      const run = () => modelsForRun(deps(), at.analyst, at.workspaceId, 'analysis');
      const good = await ask(await run());
      expect(good.error).toBeUndefined();
      // The key reached the server, so it really was in play.
      expect(ollama.hits[0]?.headers.get('authorization')).toBe(`Bearer ${KEY}`);
      ollama.play({ kind: 'status', status: 401, message: `invalid key ${KEY}` });
      const bad = await ask(await run());
      expect(bad.error).toBe('auth_failed');

      const answers = [
        created,
        await updateProviderConnection(deps(), at.owner, created.id, { apiKey: KEY }),
        await listProviderConnections(deps(), at.owner),
        await getOrganizationModelChoice(database.db, at.owner),
        await getWorkspaceModelChoice(deps(), at.owner, at.workspaceId),
        good.events,
        bad.events,
        await row(created.id),
        await database.db
          .select()
          .from(auditEntries)
          .where(eq(auditEntries.organizationId, at.organizationId)),
      ];
      // Admins see the last four characters of a key, and nothing longer.
      expect(JSON.stringify(answers)).not.toContain(KEY.slice(-5));
      expect(Bun.inspect(logged)).not.toContain(KEY.slice(-4));
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  test('admins see the last four characters of a long key, and nobody else any', async () => {
    const at = await tenant();
    const long = await createProviderConnection(
      deps(),
      at.owner,
      local('long', 'key-0123456-wxyz'),
    );
    const short = await createProviderConnection(
      deps(),
      at.owner,
      local('short', 'key-012345-wxyz'),
    );
    expect(long).toMatchObject({ keyTail: 'wxyz', keyUnreadable: false });
    expect(short).toMatchObject({ hasKey: true, keyTail: null, keyUnreadable: false });
    const others = [
      await getWorkspaceModelChoice(deps(), at.owner, at.workspaceId),
      await database.db
        .select()
        .from(auditEntries)
        .where(eq(auditEntries.organizationId, at.organizationId)),
    ];
    expect(JSON.stringify(others)).not.toContain('wxyz');

    // A key this server can no longer read does not break the list.
    const changed = deps({
      keyring: { currentId: '1', keys: new Map([['1', Buffer.alloc(32, 9)]]) },
    });
    const { connections } = await listProviderConnections(changed, at.owner);
    expect(connections.map((each) => [each.keyTail, each.keyUnreadable])).toEqual([
      [null, true],
      [null, true],
    ]);
  });

  test('a ciphertext moved to another connection fails to decrypt', async () => {
    const at = await tenant();
    const first = await createProviderConnection(deps(), at.owner, local('first'));
    const second = await createProviderConnection(deps(), at.owner, local('second'));
    const { keyCiphertext } = await row(first.id);
    if (!keyCiphertext) throw new Error('no key was stored');
    expect(decryptSecret(deps().keyring, keyCiphertext, keyContext(first.id))).toBe(KEY);
    expect(() => decryptSecret(deps().keyring, keyCiphertext, keyContext(second.id))).toThrow();

    await database.db
      .update(providerConnections)
      .set({ keyCiphertext })
      .where(eq(providerConnections.id, second.id));
    await setModelChoice(deps(), at.owner, {}, [chosen(second.id, 'llama')]);
    ollama.play({ kind: 'text' });
    const run = await modelsForRun(deps(), at.analyst, at.workspaceId, 'analysis');
    expect((await ask(run)).error).toBe('auth_failed');
    expect(ollama.hits).toHaveLength(0);
  });
});

describe('an Ollama-compatible server', () => {
  const closed = () => deps({ network: async () => ({}) });

  test('a private address is refused unless the operator allows it', async () => {
    const at = await tenant();
    for (const baseUrl of [ollama.url, 'http://192.168.1.4:11434']) {
      await expect(
        createProviderConnection(closed(), at.owner, { ...local('no'), baseUrl }),
      ).rejects.toMatchObject({ status: 422, code: 'ADDRESS_REFUSED' });
    }
    const created = await createProviderConnection(deps(), at.owner, local('yes'));
    await expect(
      updateProviderConnection(closed(), at.owner, created.id, { baseUrl: ollama.url }),
    ).rejects.toMatchObject({ code: 'ADDRESS_REFUSED' });

    // Saved while allowed: it is checked again when it is used.
    await setModelChoice(deps(), at.owner, {}, [chosen(created.id, 'llama')]);
    ollama.play({ kind: 'text' });
    const run = await modelsForRun(closed(), at.analyst, at.workspaceId, 'analysis');
    expect((await ask(run)).error).toBe('address_refused');
    expect(ollama.hits).toHaveLength(0);
  });

  test('changing the server needs the key again', async () => {
    const at = await tenant();
    const created = await createProviderConnection(deps(), at.owner, local('local'));
    const other = 'http://127.0.0.1:1';
    await expect(
      updateProviderConnection(deps(), at.owner, created.id, { baseUrl: other }),
    ).rejects.toMatchObject({ status: 400, code: 'KEY_REQUIRED' });
    // The same server, another path: the key stays where it was entered.
    await updateProviderConnection(deps(), at.owner, created.id, { baseUrl: `${ollama.url}/v2` });
    const moved = await updateProviderConnection(deps(), at.owner, created.id, {
      baseUrl: other,
      apiKey: null,
    });
    expect(moved).toMatchObject({ baseUrl: other, hasKey: false });
    expect((await row(created.id)).keyCiphertext).toBeNull();
  });
});

describe('the model choice', () => {
  test('workspace before organization, the task before the default, in order', async () => {
    const at = await tenant();
    const connection = await createProviderConnection(deps(), at.owner, local('local'));
    const models = async (task: 'analysis' | 'title') => {
      const found = await getWorkspaceModelChoice(deps(), at.owner, at.workspaceId);
      return found.effective[task]?.map((entry) => entry.model);
    };
    const set = (scope: Parameters<typeof setModelChoice>[2], ...names: string[]) =>
      setModelChoice(
        deps(),
        at.owner,
        scope,
        names.map((name) => chosen(connection.id, name)),
      );

    await set({}, 'org', 'org-fallback');
    await set({ task: 'title' }, 'org-title');
    expect(await models('analysis')).toEqual(['org', 'org-fallback']);
    expect(await models('title')).toEqual(['org-title']);

    await set({ workspaceId: at.workspaceId }, 'workspace');
    expect(await models('title')).toEqual(['workspace']);
    await set({ workspaceId: at.workspaceId, task: 'title' }, 'workspace-title');
    expect(await models('title')).toEqual(['workspace-title']);
    expect(await models('analysis')).toEqual(['workspace']);

    await set({ workspaceId: at.workspaceId });
    await set({ workspaceId: at.workspaceId, task: 'title' });
    expect(await models('title')).toEqual(['org-title']);
  });

  test('a run without a model says so', async () => {
    const at = await tenant();
    await expect(
      modelsForRun(deps(), at.analyst, at.workspaceId, 'analysis'),
    ).rejects.toMatchObject({ status: 409, code: 'NO_MODEL' });
  });

  test('the platform is offered only where the operator configured it', async () => {
    const at = await tenant();
    const entry = { connection: { platform: 'ollama' as const }, model: 'llama' };
    await expect(setModelChoice(deps(), at.owner, {}, [entry])).rejects.toMatchObject({
      code: 'NOT_OFFERED',
    });
    // The operator's own server needs no entry in the allow list.
    const offered = deps({
      platform: { ollama: { baseUrl: ollama.url } },
      network: async () => ({}),
    });
    await setModelChoice(offered, at.owner, {}, [entry]);
    ollama.play({ kind: 'text' });
    const run = await modelsForRun(offered, at.analyst, at.workspaceId, 'analysis');
    expect((await ask(run)).error).toBeUndefined();
    expect(run.used()).toEqual({ provider: 'ollama', model: 'llama' });
  });

  test('a connection in use cannot be removed', async () => {
    const at = await tenant();
    const created = await createProviderConnection(deps(), at.owner, local('local'));
    await setModelChoice(deps(), at.owner, {}, [chosen(created.id, 'llama')]);
    await expect(deleteProviderConnection(database.db, at.owner, created.id)).rejects.toMatchObject(
      { status: 409, code: 'CONNECTION_IN_USE' },
    );
    await setModelChoice(deps(), at.owner, {}, []);
    await deleteProviderConnection(database.db, at.owner, created.id);
  });

  test('the database refuses a choice that names another organization (T1)', async () => {
    const mine = await tenant();
    const theirs = await tenant();
    const connection = await createConnectionRow(database.db, {
      organizationId: theirs.organizationId,
    });
    const write = createModelChoice(database.db, {
      organizationId: mine.organizationId,
      connectionId: connection.id,
      position: 0,
      model: 'm',
    });
    await expect(write).rejects.toMatchObject({
      cause: { code: '23503', constraint: 'model_choices_connection_fk' },
    });
  });
});
