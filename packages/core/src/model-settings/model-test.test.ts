import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { ModelProvider } from '@datapilot/contracts';
import { auditEntries } from '@datapilot/db';
import {
  createMember,
  createOrganization,
  createTestDatabase,
  createWorkspace,
  createWorkspaceMember,
  type TestDatabase,
} from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import { stubProvider } from '../../../ai/test/stubs.ts';
import { loadActor } from '../access/load.ts';
import {
  createProviderConnection,
  currentModel,
  type ModelDeps,
  setModelChoice,
  testModel,
} from './index.ts';

const KEY = 'sk-test-SECRET-123456789';
const ollama = stubProvider('ollama');
const anthropic = stubProvider('anthropic');
const openai = stubProvider('openai');
const gemini = stubProvider('gemini');
const openrouter = stubProvider('openrouter');
const stubs = { anthropic, openai, gemini, openrouter, ollama };

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
}, 60_000);
afterAll(async () => {
  for (const stub of Object.values(stubs)) stub.stop();
  await database?.drop();
}, 60_000);

const deps = (more: Partial<ModelDeps> = {}): ModelDeps => ({
  db: database.db,
  keyring: { currentId: '1', keys: new Map([['1', Buffer.alloc(32, 3)]]) },
  network: async () => ({ allow: ['127.0.0.1/32'] }),
  platform: Object.fromEntries(
    Object.entries(stubs).map(([name, stub]) => [name, { apiKey: KEY, baseUrl: stub.url }]),
  ),
  ...more,
});

async function tenant() {
  const organization = await createOrganization(database.db);
  const workspace = await createWorkspace(database.db, organization.id);
  const join = async (
    organizationRole: 'owner' | 'member',
    role?: 'admin' | 'analyst' | 'viewer',
  ) => {
    const member = await createMember(database.db, organization.id, organizationRole);
    if (role) {
      await createWorkspaceMember(database.db, {
        organizationId: organization.id,
        workspaceId: workspace.id,
        memberId: member.id,
        role,
      });
    }
    return loadActor(database.db, member.userId, organization.id);
  };
  return {
    organizationId: organization.id,
    workspaceId: workspace.id,
    owner: await join('owner'),
    admin: await join('member', 'admin'),
    analyst: await join('member', 'analyst'),
    viewer: await join('member', 'viewer'),
    outsider: await join('member'),
  };
}

const platform = (provider: ModelProvider) => ({
  connection: { platform: provider },
  model: 'a-model',
});
const local = () => ({
  name: 'Office',
  provider: 'ollama' as const,
  baseUrl: ollama.url,
  apiKey: KEY,
});

/** Where each API takes the cap on the answer. */
type Body = Partial<{
  max_tokens: number;
  max_output_tokens: number;
  max_completion_tokens: number;
  generationConfig: { maxOutputTokens?: number };
  options: { num_predict?: number };
}>;
const caps: Record<ModelProvider, (body: Body) => unknown> = {
  anthropic: (body) => body.max_tokens,
  openai: (body) => body.max_output_tokens,
  gemini: (body) => body.generationConfig?.maxOutputTokens,
  openrouter: (body) => body.max_completion_tokens,
  ollama: (body) => body.options?.num_predict,
};

describe('testing a model', () => {
  test.each(Object.keys(stubs) as ModelProvider[])(
    'sends %s one request with a small output cap',
    async (provider) => {
      const at = await tenant();
      stubs[provider].play({ kind: 'text' });
      expect(await testModel(deps(), at.owner, {}, platform(provider))).toEqual({ ok: true });
      expect(stubs[provider].hits).toHaveLength(1);
      expect(caps[provider](stubs[provider].hits[0]?.body ?? {})).toBe(16);
    },
  );

  test.each([
    [401, 'auth_failed' as const],
    [404, 'model_not_found' as const],
    [529, 'overloaded' as const],
  ])('a %i answer is the code %s and nothing else', async (status, code) => {
    const at = await tenant();
    anthropic.play({ kind: 'status', status, message: `secret ${KEY}` });
    expect(await testModel(deps(), at.owner, {}, platform('anthropic'))).toEqual({
      ok: false,
      code,
    });
    expect(anthropic.hits).toHaveLength(1);
  });

  test('a provider that does not answer in time is a timeout', async () => {
    const at = await tenant();
    ollama.play({ kind: 'text', hang: true });
    const result = await testModel(deps(), at.owner, {}, platform('ollama'), { timeoutMs: 100 });
    expect(result).toEqual({ ok: false, code: 'timeout' });
  });

  test('is audited without what the model said, and limited per organization', async () => {
    const at = await tenant();
    const connection = await createProviderConnection(deps(), at.owner, local());
    const entry = { connection: { connectionId: connection.id }, model: 'llama' };
    ollama.play({ kind: 'text' });
    for (let turn = 0; turn < 5; turn += 1) await testModel(deps(), at.owner, {}, entry);
    await expect(testModel(deps(), at.owner, {}, entry)).rejects.toMatchObject({
      status: 429,
      code: 'TOO_MANY_REQUESTS',
    });
    expect(ollama.hits).toHaveLength(5);
    const entries = await database.db
      .select()
      .from(auditEntries)
      .where(eq(auditEntries.organizationId, at.organizationId));
    const tests = entries.filter((found) => found.action === 'provider_connection.tested');
    expect(tests).toHaveLength(5);
    expect(tests[0]).toMatchObject({ targetId: connection.id, changedFields: [] });
    expect(JSON.stringify(entries)).not.toContain('Hello');

    // Another organization has its own count.
    const other = await tenant();
    expect(await testModel(deps(), other.owner, {}, platform('ollama'))).toEqual({ ok: true });
  });

  test('is for whoever may choose that model', async () => {
    const at = await tenant();
    const theirs = await tenant();
    const inside = { workspaceId: at.workspaceId };
    const run = (actor: typeof at.owner, scope: { workspaceId?: string }) =>
      testModel(deps(), actor, scope, platform('ollama'));
    ollama.play({ kind: 'text' });
    expect(await run(at.admin, inside)).toEqual({ ok: true });
    await expect(run(at.admin, {})).rejects.toMatchObject({ status: 403 });
    await expect(run(at.analyst, inside)).rejects.toMatchObject({ status: 403 });
    await expect(run(at.outsider, inside)).rejects.toMatchObject({ status: 404 });
    await expect(run(theirs.owner, inside)).rejects.toMatchObject({ status: 404 });

    const connection = await createProviderConnection(deps(), theirs.owner, local());
    const foreign = { connection: { connectionId: connection.id }, model: 'llama' };
    await expect(testModel(deps(), at.owner, {}, foreign)).rejects.toMatchObject({ status: 404 });
    await expect(
      testModel(deps({ platform: {} }), at.owner, {}, platform('ollama')),
    ).rejects.toMatchObject({ code: 'NOT_OFFERED' });
  });
});

describe('the current model', () => {
  test('says when nothing is chosen', async () => {
    const at = await tenant();
    expect((await currentModel(deps(), at.viewer, at.workspaceId)).chosen).toBe(false);
  });

  test('gives every workspace role the provider, model and connection name only', async () => {
    const at = await tenant();
    const connection = await createProviderConnection(deps(), at.owner, local());
    await setModelChoice(deps(), at.owner, {}, [
      { connection: { connectionId: connection.id }, model: 'llama' },
      platform('openai'),
    ]);
    for (const actor of [at.viewer, at.analyst, at.admin, at.owner]) {
      const current = await currentModel(deps(), actor, at.workspaceId);
      expect(current.chosen).toBe(true);
      expect(current.tasks.analysis).toEqual([
        { provider: 'ollama', model: 'llama', connectionName: 'Office' },
        { provider: 'openai', model: 'a-model', connectionName: null },
      ]);
      expect(current.default).toEqual(current.tasks.analysis);
      expect(JSON.stringify(current)).not.toContain(connection.id);
      expect(JSON.stringify(current)).not.toContain('127.0.0.1');
    }
    await expect(currentModel(deps(), at.outsider, at.workspaceId)).rejects.toMatchObject({
      status: 404,
    });
    // A model whose platform access was withdrawn is not the current one.
    const later = await currentModel(deps({ platform: {} }), at.viewer, at.workspaceId);
    expect(later.tasks.analysis).toHaveLength(1);
  });
});
