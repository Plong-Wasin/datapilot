import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  agentRuns,
  conversations as conversationRows,
  usageEntries,
  workspaces,
} from '@datapilot/db';
import {
  createMember,
  createOrganization,
  createWorkspace,
  createWorkspaceMember,
} from '@datapilot/db/testing';
import { eq, sql } from 'drizzle-orm';
import { stubProvider } from '../../../ai/test/stubs.ts';
import { loadActor } from '../access/load.ts';
import { executeRun } from '../agent-runs/execute.ts';
import { cancelRun } from '../agent-runs/index.ts';
import { createRunWorld, currentTimeTool, silentAnnouncer } from '../agent-runs/testing.ts';
import type { RunTool } from '../agent-runs/tools.ts';
import { listAudit } from '../audit/index.ts';
import { deleteConversation, startConversation } from '../conversations/index.ts';
import { type ModelDeps, testModel } from '../model-settings/index.ts';
import {
  getUsage,
  monthOf,
  recordRunTokens,
  recordUsage,
  removeUsagePrice,
  setUsagePrice,
} from './index.ts';

let world: Awaited<ReturnType<typeof createRunWorld>>;
const openai = stubProvider('openai');
beforeAll(async () => {
  world = await createRunWorld();
}, 60_000);
afterAll(async () => {
  openai.stop();
  await world?.drop();
}, 60_000);

const db = () => world.database.db;
const conversations = () => ({ db: db(), enqueue: async () => {} });
const NOW = '2026-03';

/** A tenant with every role of the permission table. */
async function tenant() {
  const organization = await createOrganization(db());
  const workspace = await createWorkspace(db(), organization.id);
  const person = async (
    organizationRole: 'owner' | 'admin' | 'member',
    role?: 'admin' | 'analyst' | 'viewer',
    workspaceId = workspace.id,
  ) => {
    const member = await createMember(db(), organization.id, organizationRole);
    if (role) {
      await createWorkspaceMember(db(), {
        organizationId: organization.id,
        workspaceId,
        memberId: member.id,
        role,
      });
    }
    return loadActor(db(), member.userId, organization.id);
  };
  return {
    organizationId: organization.id,
    workspaceId: workspace.id,
    person,
    owner: await person('owner'),
    admin: await person('admin'),
    workspaceAdmin: await person('member', 'admin'),
    analyst: await person('member', 'analyst'),
    viewer: await person('member', 'viewer'),
    member: await person('member'),
  };
}
type Tenant = Awaited<ReturnType<typeof tenant>>;

const spend = (
  at: Tenant,
  more: Partial<Parameters<typeof recordUsage>[1]> & { input?: number; output?: number } = {},
) => {
  const { input = 1_000_000, output = 500_000, ...rest } = more;
  return recordUsage(db(), {
    organizationId: at.organizationId,
    workspaceId: at.workspaceId,
    userId: at.analyst.userId,
    kind: 'run',
    sourceId: crypto.randomUUID(),
    provider: 'anthropic',
    model: 'm1',
    inputTokens: input,
    outputTokens: output,
    at: new Date(`${NOW}-10T00:00:00Z`),
    ...rest,
  });
};

const price = (more: object = {}) => ({
  provider: 'anthropic' as const,
  model: 'm1',
  inputPerMillion: 3,
  outputPerMillion: 15,
  currency: 'USD',
  ...more,
});

describe('tokens and prices (D-6)', () => {
  test('without a price only tokens show; a price makes an estimate and says what was used', async () => {
    const at = await tenant();
    await spend(at);
    const before = await getUsage(db(), at.owner);
    expect(before.totals).toMatchObject({
      inputTokens: 1_000_000,
      outputTokens: 500_000,
      runs: 1,
      costs: [],
      unpricedTokens: 1_500_000,
    });
    expect(before.byModel).toMatchObject([{ model: 'm1', price: null, cost: null }]);

    await setUsagePrice(db(), at.owner, price());
    const priced = await getUsage(db(), at.owner);
    expect(priced.totals).toMatchObject({
      costs: [{ currency: 'USD', amount: 10.5 }],
      unpricedTokens: 0,
    });
    expect(priced.byModel).toMatchObject([
      { price: { inputPerMillion: 3, outputPerMillion: 15, currency: 'USD' }, cost: 10.5 },
    ]);
  });

  test('a price change applies to the view, past months included', async () => {
    const at = await tenant();
    await spend(at, { at: new Date('2026-01-10T00:00:00Z') });
    await setUsagePrice(db(), at.owner, price());
    await setUsagePrice(db(), at.admin, price({ inputPerMillion: 1, outputPerMillion: 2 }));
    const found = await getUsage(db(), at.owner, { month: '2026-01' });
    expect(found.totals.costs).toEqual([{ currency: 'USD', amount: 2 }]);
    await removeUsagePrice(db(), at.owner, { provider: 'anthropic', model: 'm1' });
    expect((await getUsage(db(), at.owner)).totals.costs).toEqual([]);
  });

  test('two currencies are never added up', async () => {
    const at = await tenant();
    await spend(at);
    await spend(at, { model: 'm2' });
    await setUsagePrice(db(), at.owner, price());
    await setUsagePrice(db(), at.owner, price({ model: 'm2', currency: 'THB' }));
    const found = await getUsage(db(), at.owner);
    const both = [
      { currency: 'THB', amount: 10.5 },
      { currency: 'USD', amount: 10.5 },
    ];
    expect(found.totals.costs).toEqual(both);
    expect(found.byWorkspace[0]?.costs).toEqual(both);
    expect(found.byMember[0]?.costs).toEqual(both);
    expect(found.byMonth[0]?.costs).toEqual(both);
  });

  test('only owners and admins of the organization set a price, and it is audited', async () => {
    const at = await tenant();
    for (const actor of [at.workspaceAdmin, at.analyst, at.viewer, at.member]) {
      await expect(setUsagePrice(db(), actor, price())).rejects.toMatchObject({ status: 403 });
      await expect(removeUsagePrice(db(), actor, price())).rejects.toMatchObject({ status: 403 });
    }
    await setUsagePrice(db(), at.owner, price());
    await setUsagePrice(db(), at.admin, price({ inputPerMillion: 4 }));
    const actions = (await listAudit(db(), at.owner)).map((entry) => entry.action);
    expect(actions).toEqual(['usage_price.saved', 'usage_price.saved']);
  });

  test('one organization’s price does not touch another’s', async () => {
    const [mine, theirs] = [await tenant(), await tenant()];
    await spend(theirs);
    await setUsagePrice(db(), mine.owner, price());
    expect((await getUsage(db(), theirs.owner)).totals.costs).toEqual([]);
  });

  test('a model test is counted, for the member who ran it', async () => {
    const at = await tenant();
    const deps: ModelDeps = {
      db: db(),
      keyring: { currentId: '1', keys: new Map([['1', Buffer.alloc(32, 3)]]) },
      network: async () => ({ allow: ['127.0.0.1/32'] }),
      platform: { openai: { apiKey: 'sk-test', baseUrl: openai.url } },
    };
    openai.play({ kind: 'text' });
    const entry = { connection: { platform: 'openai' as const }, model: 'gpt-test' };
    expect(await testModel(deps, at.owner, {}, entry)).toEqual({ ok: true });
    const found = await getUsage(db(), at.owner);
    expect(found.totals).toMatchObject({ tests: 1, runs: 0 });
    expect(found.totals.inputTokens).toBeGreaterThan(0);
    expect(found.byMember).toMatchObject([{ userId: at.owner.userId }]);
    expect(found.byModel).toMatchObject([{ provider: 'openai', model: 'gpt-test' }]);
    expect(found.byWorkspace).toMatchObject([{ workspaceId: null, organizationWork: true }]);
  });

  test('a month follows the time zone of the workspace, else UTC', async () => {
    expect(monthOf(new Date('2026-03-31T20:00:00Z'), 'Asia/Bangkok')).toBe('2026-04');
    expect(monthOf(new Date('2026-03-31T20:00:00Z'), 'UTC')).toBe('2026-03');
    const at = await tenant();
    await db()
      .update(workspaces)
      .set({ timeZone: 'Asia/Bangkok' })
      .where(eq(workspaces.id, at.workspaceId));
    await spend(at, { at: new Date('2026-03-31T20:00:00Z') });
    await spend(at, { at: new Date('2026-03-31T20:00:00Z'), workspaceId: null });
    const found = await getUsage(db(), at.owner);
    expect(found.byMonth.map((row) => row.month)).toEqual(['2026-04', '2026-03']);
    expect(found.month).toBe('2026-04');
  });
});

describe('who sees what (D-7)', () => {
  test('owners and admins the organization, a workspace admin their workspace, nobody else', async () => {
    const at = await tenant();
    const other = await createWorkspace(db(), at.organizationId);
    await spend(at, { input: 10, output: 0 });
    await spend(at, { input: 100, output: 0, workspaceId: other.id });
    await spend(at, { input: 1000, output: 0, workspaceId: null, userId: at.owner.userId });

    for (const actor of [at.owner, at.admin]) {
      expect((await getUsage(db(), actor)).totals.inputTokens).toBe(1110);
      const own = await getUsage(db(), actor, { workspaceId: at.workspaceId });
      expect(own.totals.inputTokens).toBe(10);
    }
    const seen = await getUsage(db(), at.workspaceAdmin, { workspaceId: at.workspaceId });
    expect(seen.totals.inputTokens).toBe(10);
    expect(seen.byWorkspace).toHaveLength(1);
    await expect(getUsage(db(), at.workspaceAdmin)).rejects.toMatchObject({ status: 403 });
    await expect(
      getUsage(db(), at.workspaceAdmin, { workspaceId: other.id }),
    ).rejects.toMatchObject({ status: 404 });
    for (const actor of [at.analyst, at.viewer]) {
      await expect(getUsage(db(), actor)).rejects.toMatchObject({ status: 403 });
      await expect(getUsage(db(), actor, { workspaceId: at.workspaceId })).rejects.toMatchObject({
        status: 403,
      });
    }
    await expect(getUsage(db(), at.member)).rejects.toMatchObject({ status: 403 });
    await expect(getUsage(db(), at.member, { workspaceId: at.workspaceId })).rejects.toMatchObject({
      status: 404,
    });
  });

  test('another organization’s usage and workspaces stay unseen', async () => {
    const [mine, theirs] = [await tenant(), await tenant()];
    await spend(theirs);
    expect((await getUsage(db(), mine.owner)).totals.inputTokens).toBe(0);
    await expect(
      getUsage(db(), mine.owner, { workspaceId: theirs.workspaceId }),
    ).rejects.toMatchObject({ status: 404 });
  });

  test('members show as counts, never with a question', async () => {
    const at = await tenant();
    const started = await startConversation(
      conversations(),
      at.analyst,
      at.workspaceId,
      'a very private question',
    );
    const { run } = world.deps([
      { steps: [{ text: 'ok' }], usage: { promptTokens: 5, completionTokens: 1 } },
    ]);
    await executeRun(run, started.run.id);
    expect(JSON.stringify(await getUsage(db(), at.owner))).not.toContain('private question');
  });
});

describe('every run counts, once', () => {
  async function asked(at: Tenant) {
    const started = await startConversation(conversations(), at.analyst, at.workspaceId, 'Orders?');
    return { conversationId: started.conversation.id, runId: started.run.id };
  }
  const turn = (input: number, more: object = {}) => ({
    steps: [{ tool: 'current_time', input: {} }],
    usage: { promptTokens: input, completionTokens: 1 },
    ...more,
  });
  const done = (input: number) => ({
    steps: [{ text: 'Done.' }],
    usage: { promptTokens: input, completionTokens: 1 },
  });
  const tools = [currentTimeTool];
  const totals = async (at: Tenant) => (await getUsage(db(), at.owner)).totals;

  test('a failed run', async () => {
    const at = await tenant();
    const { runId } = await asked(at);
    const { run } = world.deps([turn(10)], { tools, limits: { stepLimit: 1 } });
    await executeRun(run, runId);
    expect((await world.stored(runId)).status).toBe('failed');
    expect(await totals(at)).toMatchObject({ inputTokens: 10, outputTokens: 1, runs: 1 });
  });

  test('a cancelled run', async () => {
    const at = await tenant();
    const { runId } = await asked(at);
    const cancel: RunTool = {
      ...currentTimeTool,
      run: async () => {
        await cancelRun(
          { db: db(), announcer: silentAnnouncer },
          at.analyst,
          at.workspaceId,
          runId,
        );
        return {};
      },
    };
    const { run } = world.deps([turn(10), done(20)], { tools: [cancel] });
    await executeRun(run, runId);
    expect((await world.stored(runId)).status).toBe('cancelled');
    expect(await totals(at)).toMatchObject({ inputTokens: 10, outputTokens: 1, runs: 1 });
  });

  test('tokens reported after the run was cancelled, or its conversation deleted', async () => {
    const at = await tenant();
    const { runId } = await asked(at);
    const run = await world.stored(runId);
    await cancelRun({ db: db(), announcer: silentAnnouncer }, at.analyst, at.workspaceId, runId);
    const late = () =>
      recordRunTokens(
        db(),
        { run, where: eq(agentRuns.id, runId) },
        { provider: 'openai', model: 'fake-model' },
        { inputTokens: 7, outputTokens: 1 },
      );
    await late();
    await deleteConversation(
      { db: db(), announcer: silentAnnouncer },
      at.analyst,
      at.workspaceId,
      run.conversationId,
    );
    await late();
    expect(await totals(at)).toMatchObject({ inputTokens: 14, outputTokens: 2, runs: 1 });
  });

  test('months, runs and models hold together over many rows', async () => {
    const at = await tenant();
    const sourceId = crypto.randomUUID();
    // One run that two models worked on is one run.
    await spend(at, { sourceId });
    await spend(at, { sourceId, model: 'm2' });
    await spend(at, { at: new Date('2026-01-10T00:00:00Z'), model: 'old' });
    const found = await getUsage(db(), at.owner);
    expect(found.byMonth.map(({ month, runs, inputTokens }) => [month, runs, inputTokens])).toEqual(
      [
        [NOW, 1, 2_000_000],
        ['2026-01', 1, 1_000_000],
      ],
    );
    expect(found.models.map((each) => each.model)).toEqual(['m1', 'm2', 'old']);
  });

  test('a retried run adds its attempts, and nothing twice', async () => {
    const at = await tenant();
    const { runId } = await asked(at);
    // The first attempt loses the run after one model call, as when its worker dies.
    const lose: RunTool = {
      ...currentTimeTool,
      run: async () => {
        await db()
          .update(agentRuns)
          .set({ claim: crypto.randomUUID(), leaseExpiresAt: sql`now() - interval '1 second'` })
          .where(eq(agentRuns.id, runId));
        return {};
      },
    };
    await executeRun(world.deps([turn(10), done(0)], { tools: [lose] }).run, runId);
    const { run } = world.deps([done(20)]);
    const model = await run.models(at.analyst, at.workspaceId);
    const used = () => ({ provider: 'openai', model: 'fallback' });
    await executeRun({ ...run, models: async () => ({ ...model, used }) }, runId);
    expect((await world.stored(runId)).status).toBe('completed');
    const found = await getUsage(db(), at.owner);
    expect(found.totals).toMatchObject({ inputTokens: 30, outputTokens: 2, runs: 1 });
    expect(found.byModel.map((row) => [row.model, row.inputTokens]).sort()).toEqual([
      ['fake-model', 10],
      ['fallback', 20],
    ]);
  });

  test('a deleted conversation leaves its usage, without the question', async () => {
    const at = await tenant();
    const { conversationId, runId } = await asked(at);
    await executeRun(world.deps([done(10)]).run, runId);
    await deleteConversation(
      { db: db(), announcer: silentAnnouncer },
      at.analyst,
      at.workspaceId,
      conversationId,
    );
    expect(
      await db().select().from(conversationRows).where(eq(conversationRows.id, conversationId)),
    ).toEqual([]);
    expect(await totals(at)).toMatchObject({ inputTokens: 10, outputTokens: 1, runs: 1 });
  });

  test('a deleted workspace leaves its usage with the organization', async () => {
    const at = await tenant();
    await spend(at, { input: 7, output: 0 });
    await db().delete(workspaces).where(eq(workspaces.id, at.workspaceId));
    const found = await getUsage(db(), at.owner);
    expect(found.byWorkspace).toMatchObject([{ workspaceId: null, inputTokens: 7 }]);
  });

  test('the migration counts runs that were there before it', async () => {
    const at = await tenant();
    const { runId } = await asked(at);
    await db()
      .update(agentRuns)
      .set({ inputTokens: 40, outputTokens: 2, provider: 'anthropic', model: 'old' })
      .where(eq(agentRuns.id, runId));
    const folder = new URL('../../../db/migrations/', import.meta.url).pathname;
    const files = [...new Bun.Glob('0*.sql').scanSync(folder)].sort();
    const texts = await Promise.all(files.map((file) => Bun.file(folder + file).text()));
    const backfill = texts
      .flatMap((text) => text.split('--> statement-breakpoint'))
      .find((statement) => statement.includes('INSERT INTO "usage_entries"'));
    // The table is new when the migration runs.
    await db().delete(usageEntries);
    await world.database.pool.query(backfill ?? 'select no_backfill');
    expect(await totals(at)).toMatchObject({ inputTokens: 40, outputTokens: 2, runs: 1 });
  });
});
