// Shared by the report and export tests: a synced data source, answers of the analyst, and one
// person of every role, here and elsewhere.
import { type agentRuns, auditEntries } from '@datapilot/db';
import {
  createAgentRun,
  createConversation,
  createMember,
  createWorkspace,
  createWorkspaceMember,
} from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { loadActor } from '../access/load.ts';
import type { Limits } from '../data-sources/deps.ts';
import { createWorld } from '../data-sources/testing.ts';
import { executeQuery } from '../query-execution/index.ts';

export const CUSTOMERS = 'select id, name from shop.customers order by id';
export const ORDERS = 'select id, total, placed from shop.orders order by id';

/** A program with one table for each result. */
export const tables = (resultIds: string[]) =>
  [
    `root = Stack([${resultIds.map((_, at) => `t${at}`).join(', ')}])`,
    ...resultIds.map((id, at) => `t${at} = DataTable("${id}")`),
  ].join('\n');

export async function createReportWorld() {
  const world = await createWorld();
  const { db } = world.database;

  async function place(limits: Partial<Limits> = {}) {
    const at = await world.tenant();
    const deps = world.deps(limits);
    const source = await world.source(deps, at);
    const { id: organizationId } = at.organization;
    const viewer = await at.person('viewer');

    /** A completed answer of `actor` that shows the rows of these statements. */
    async function answer(statements = [CUSTOMERS, ORDERS], actor: Actor = at.analyst) {
      const resultIds: string[] = [];
      for (const statement of statements) {
        const done = await executeQuery(deps, actor, at.workspaceId, source.id, statement);
        if (!done.resultId) throw new Error(done.error?.message);
        resultIds.push(done.resultId);
      }
      const run = await completed(tables(resultIds), actor);
      return { runId: run.id, resultIds };
    }

    /** A completed run of `actor` with this program as its answer. */
    async function completed(
      program: string,
      actor: Actor = at.analyst,
      timeZone = 'UTC',
      record: Partial<typeof agentRuns.$inferInsert> = {},
    ) {
      const conversation = await createConversation(db, {
        organizationId,
        workspaceId: at.workspaceId,
        authorUserId: actor.userId,
      });
      return createAgentRun(db, conversation, {
        status: 'completed',
        answer: program,
        timeZone,
        ...record,
      });
    }

    /** A member with a role in the organization and none in the workspace. */
    async function member(role: 'owner' | 'admin') {
      const { userId } = await createMember(db, organizationId, role);
      return loadActor(db, userId, organizationId);
    }

    /** An admin of another workspace of the same organization. */
    async function elsewhere() {
      const workspace = await createWorkspace(db, organizationId);
      const { userId, id: memberId } = await createMember(db, organizationId);
      await createWorkspaceMember(db, {
        organizationId,
        workspaceId: workspace.id,
        memberId,
        role: 'admin',
      });
      return { workspaceId: workspace.id, admin: await loadActor(db, userId, organizationId) };
    }

    return { ...at, deps, source, viewer, answer, completed, member, elsewhere };
  }

  type Place = Awaited<ReturnType<typeof place>>;

  /** Everyone a permission is tested with. `outsider` owns another organization. */
  async function everyone(at: Place) {
    const other = await world.tenant();
    const { userId } = await createMember(db, other.organization.id, 'owner');
    return {
      owner: await at.member('owner'),
      organizationAdmin: await at.member('admin'),
      admin: at.admin,
      analyst: at.analyst,
      viewer: at.viewer,
      otherWorkspace: (await at.elsewhere()).admin,
      outsider: await loadActor(db, userId, other.organization.id),
    };
  }

  const audited = async (targetId: string) =>
    (await db.select().from(auditEntries).where(eq(auditEntries.targetId, targetId)))
      .sort((a, b) => a.id - b.id)
      .map((entry) => [entry.action, entry.actorUserId]);

  return { ...world, place, everyone, audited };
}
