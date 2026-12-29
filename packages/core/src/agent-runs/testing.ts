// Shared by the agent run tests: members of a workspace, and runs on a scripted model.
import { createFakeAdapter, type FakeTurn } from '@datapilot/ai/testing';
import { agentRuns, runEvents } from '@datapilot/db';
import {
  createMember,
  createOrganization,
  createTestDatabase,
  createWorkspace,
  createWorkspaceMember,
  type TestDatabase,
} from '@datapilot/db/testing';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { loadActor } from '../access/load.ts';
import { createLogger } from '../logger.ts';
import type { Announcer } from './announce.ts';
import { DEFAULT_RUN_LIMITS, type RunDeps, type RunLimits } from './execute.ts';
import type { RunTool } from './tools.ts';

export const currentTimeTool: RunTool = {
  name: 'current_time',
  description: 'The current date and time in UTC.',
  inputSchema: z.object({}),
  run: async () => ({ now: new Date().toISOString() }),
};

export const silentAnnouncer: Announcer = {
  publish: async () => {},
  subscribe: async () => () => {},
  close: () => {},
};

export async function createRunWorld() {
  const database: TestDatabase = await createTestDatabase();
  const { db } = database;

  async function tenant() {
    const organization = await createOrganization(db);
    const workspace = await createWorkspace(db, organization.id);
    const person = async (role: 'admin' | 'analyst' | 'viewer') => {
      const member = await createMember(db, organization.id);
      await createWorkspaceMember(db, {
        organizationId: organization.id,
        workspaceId: workspace.id,
        memberId: member.id,
        role,
      });
      return loadActor(db, member.userId, organization.id);
    };
    return { organization, workspaceId: workspace.id, analyst: await person('analyst'), person };
  }

  /** What `executeRun` needs, with a model that plays these turns. */
  function deps(
    turns: FakeTurn[],
    more: { tools?: RunTool[]; limits?: Partial<RunLimits> } & Partial<
      Omit<RunDeps, 'tools' | 'limits'>
    > = {},
  ) {
    const fake = createFakeAdapter(turns);
    const run: RunDeps = {
      db,
      announcer: silentAnnouncer,
      logger: createLogger({ write: () => {} }),
      models: async () => ({
        adapter: fake.adapter,
        used: () => ({ provider: 'anthropic', model: 'fake-model' }),
      }),
      ...more,
      tools: more.tools ?? [],
      systemPrompt: () => 'You are a test agent.',
      limits: { ...DEFAULT_RUN_LIMITS, heartbeatMs: 50, ...more.limits },
    };
    return { run, calls: fake.calls };
  }

  const stored = async (runId: string) => {
    const [found] = await db.select().from(agentRuns).where(eq(agentRuns.id, runId));
    if (!found) throw new Error('no such run');
    return found;
  };

  const events = async (runId: string) =>
    (
      await db
        .select()
        .from(runEvents)
        .where(eq(runEvents.runId, runId))
        .orderBy(asc(runEvents.seq))
    ).map(({ seq, attempt, data }) => ({ seq, attempt, ...JSON.parse(data) }));

  return { database, tenant, deps, stored, events, drop: () => database.drop() };
}

/** Waits for a condition that another task or process brings about. */
export async function until(condition: () => Promise<boolean> | boolean, timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await Bun.sleep(20);
  }
}
