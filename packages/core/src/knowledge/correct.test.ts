// What a reader finds under an answer, to correct the definitions behind it.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { agentRuns, dataSources, queryExecutions, queryResults } from '@datapilot/db';
import { createTestDatabase, type TestDatabase } from '@datapilot/db/testing';
import { eq, sql } from 'drizzle-orm';
import { answeredRun } from '../answer-feedback/testing.ts';
import { getAnswerKnowledge, keepExample } from './correct.ts';
import {
  approveKnowledgeVersion,
  deprecateKnowledge,
  rejectKnowledgeVersion,
  saveKnowledgeVersion,
} from './index.ts';
import { proposeKnowledge } from './propose.ts';
import { createKnowledgeWorld, readOf, refused, term, write } from './testing.ts';

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database?.drop());

const read = (
  world: Awaited<ReturnType<typeof createKnowledgeWorld>>,
  runId: string,
  actor = world.people.analyst,
) => getAnswerKnowledge(world.db, actor, world.workspaceId, runId);

describe('the definitions an answer used', () => {
  test('each with who approved it and when, and what the answer said', async () => {
    const world = await createKnowledgeWorld(database);
    const made = await write(world, term('Net sales'));
    const wide = await write(world, term('Customer'), world.people.owner, 'organization');
    const runId = await answeredRun(world, world.people.analyst, {
      used: [made.versionId, wide.versionId],
      answer:
        'root = Stack([a, b])\na = Text("Net sales were high.")\nb = InsightCard("Refunds", "Few this month.", ["r1"])',
    });
    const found = await read(world, runId);
    expect(found.used).toMatchObject([
      { itemId: made.id, versionId: made.versionId, title: 'Net sales', changed: false },
      { itemId: wide.id, title: 'Customer', workspaceId: null, changed: false },
    ]);
    expect(found.used[0]?.approvedAt).toBeInstanceOf(Date);
    expect(found.used[0]?.approvedByName).toEqual(expect.any(String));
    expect(found.statement).toBe('Net sales were high.\nRefunds\nFew this month.');
    expect(found.unseen).toBe(0);
    expect(found.proposals).toEqual([]);
  });

  test('a definition that changed since the answer says so, and one no longer true', async () => {
    const world = await createKnowledgeWorld(database);
    const edited = await write(world, term('Net sales'));
    const gone = await write(world, term('Basket'));
    const runId = await answeredRun(world, world.people.analyst, {
      used: [edited.versionId, gone.versionId],
    });
    await saveKnowledgeVersion(world.deps, world.people.admin, world.workspaceId, edited.id, {
      title: 'Net sales',
      body: 'Sales less refunds.',
      save: 'approve',
      read: await readOf(world.db, edited.id),
    });
    await deprecateKnowledge(world.db, world.people.admin, world.workspaceId, gone.id);
    expect((await read(world, runId)).used).toMatchObject([
      { versionId: edited.versionId, changed: true, deprecated: false },
      { versionId: gone.versionId, changed: true, deprecated: true },
    ]);
  });

  test('one that is hidden from the reader now is counted, not named', async () => {
    const world = await createKnowledgeWorld(database);
    const source = await world.source();
    const made = await write(
      world,
      term('Order', { dataSourceId: source.id, references: [{ schema: 'shop', table: 'orders' }] }),
    );
    const runId = await answeredRun(world, world.people.analyst, { used: [made.versionId] });
    await source.allow('customers');
    expect(await read(world, runId)).toMatchObject({ used: [], unseen: 1 });
  });

  test('the proposals the run made, with what became of them', async () => {
    const world = await createKnowledgeWorld(database);
    const runId = await answeredRun(world, world.people.analyst);
    const proposed = await proposeKnowledge(
      world.deps,
      world.people.analyst,
      world.workspaceId,
      { type: 'term', title: 'Repeat customer', body: 'Two orders.', confidence: 'medium' },
      { agentRunId: runId },
    );
    expect((await read(world, runId)).proposals).toMatchObject([
      {
        itemId: proposed.id,
        versionId: proposed.versionId,
        title: 'Repeat customer',
        status: 'pending',
      },
    ]);
  });
});

describe('who reads it', () => {
  test('only the member who asked, while they may query', async () => {
    const world = await createKnowledgeWorld(database);
    const { owner, admin, analyst, viewer, orgAdmin } = world.people;
    const runId = await answeredRun(world, analyst);
    for (const actor of [owner, admin]) {
      expect(await refused(read(world, runId, actor))).toBe('404 NOT_FOUND');
    }
    expect(await refused(read(world, runId, viewer))).toBe('403 FORBIDDEN');
    expect(await refused(read(world, runId, orgAdmin))).toBe('403 FORBIDDEN');
    for (const actor of [owner, admin]) {
      const own = await answeredRun(world, actor);
      expect((await read(world, own, actor)).used).toEqual([]);
    }
  });

  test('another organization finds nothing', async () => {
    const world = await createKnowledgeWorld(database);
    const other = await createKnowledgeWorld(database);
    const runId = await answeredRun(world, world.people.analyst);
    expect(
      await refused(getAnswerKnowledge(world.db, other.people.admin, world.workspaceId, runId)),
    ).toBe('404 NOT_FOUND');
    expect(await refused(read(other, runId, other.people.admin))).toBe('404 NOT_FOUND');
  });
});

type World = Awaited<ReturnType<typeof createKnowledgeWorld>>;

/** A finished run with queries, written directly. `cited` ones are named by the answer. */
async function queried(
  world: World,
  queries: {
    sql?: string;
    table?: string;
    outcome?: 'succeeded' | 'failed';
    cited?: boolean;
    title?: string;
  }[],
  actor = world.people.analyst,
) {
  const source = await world.source();
  const at = {
    organizationId: world.organization.id,
    workspaceId: world.workspaceId,
    dataSourceId: source.id,
  };
  const executionIds: string[] = [];
  const lines: string[] = [];
  for (const [index, query] of queries.entries()) {
    const tables = [{ schema: 'shop', name: query.table ?? 'orders' }];
    const [execution] = await world.db
      .insert(queryExecutions)
      .values({
        ...at,
        actorUserId: actor.userId,
        sql: query.sql ?? `select ${index} from shop.orders`,
        tables,
        outcome: query.outcome ?? 'succeeded',
      })
      .returning();
    const executionId = execution?.id as string;
    executionIds.push(executionId);
    if ((query.outcome ?? 'succeeded') !== 'succeeded') continue;
    const [result] = await world.db
      .insert(queryResults)
      .values({
        ...at,
        executionId,
        actorUserId: actor.userId,
        tables,
        columns: '[]',
        rows: '[]',
        truncated: false,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning();
    if (query.cited !== false) {
      const title = query.title ? `, null, ${JSON.stringify(query.title)}` : '';
      lines.push(`t${index} = DataTable("${result?.id}"${title})`);
    }
  }
  const names = lines.map((line) => line.split(' ')[0]).join(', ');
  const runId = await answeredRun(world, actor, {
    answer: [`root = Stack([${names}])`, ...lines].join('\n'),
  });
  await world.db
    .update(agentRuns)
    .set({ queryExecutionIds: executionIds })
    .where(eq(agentRuns.id, runId));
  return { runId, source, executionIds };
}

const example = (
  sourceId: string,
  executionId: string,
  save: 'approve' | 'submit' = 'approve',
) => ({
  type: 'query' as const,
  dataSourceId: sourceId,
  title: 'How much were net sales?',
  body: 'How much were net sales?',
  details: { sql: 'select total from shop.orders' },
  references: [{ schema: 'shop', table: 'orders' }],
  evidence: { queryExecutionIds: [executionId] },
  save,
});

describe('the queries an answer offers to keep as an example', () => {
  test('cited, succeeded and readable now, named as the answer names them', async () => {
    const world = await createKnowledgeWorld(database);
    const { runId, source, executionIds } = await queried(world, [
      { title: 'Net sales by month' },
      { outcome: 'failed' },
      { cited: false },
      {},
      { table: 'secrets' },
    ]);
    const found = await read(world, runId);
    expect(found.queries).toMatchObject([
      {
        executionId: executionIds[0],
        dataSourceId: source.id,
        sql: 'select 0 from shop.orders',
        tables: [{ schema: 'shop', table: 'orders' }],
        title: 'Net sales by month',
      },
      { executionId: executionIds[3], title: null },
    ]);
    expect(found.queries).toHaveLength(2);
    expect(found.example).toBeNull();
  });

  test('none once the data source is repointed or deleted', async () => {
    const world = await createKnowledgeWorld(database);
    const { runId, source } = await queried(world, [{}]);
    const set = (values: Partial<typeof dataSources.$inferInsert>) =>
      world.db.update(dataSources).set(values).where(eq(dataSources.id, source.id));
    await set({ repointedAt: new Date(Date.now() + 1000) });
    expect((await read(world, runId)).queries).toEqual([]);
    await set({ repointedAt: null, deletedAt: new Date() });
    expect((await read(world, runId)).queries).toEqual([]);
  });

  test('not to another member, and another organization finds nothing', async () => {
    const world = await createKnowledgeWorld(database);
    const other = await createKnowledgeWorld(database);
    const { runId, source, executionIds } = await queried(world, [{}]);
    const input = example(source.id, executionIds[0] as string);
    const keep = (actor: World['people']['admin']) =>
      refused(keepExample(world.deps, actor, world.workspaceId, runId, input));
    expect(await refused(read(world, runId, world.people.admin))).toBe('404 NOT_FOUND');
    expect(await keep(world.people.admin)).toBe('404 NOT_FOUND');
    expect(await keep(other.people.admin)).toBe('404 NOT_FOUND');
  });

  test('kept: the item knows its run, and it is not a proposal of the AI', async () => {
    const world = await createKnowledgeWorld(database);
    const { analyst, admin } = world.people;
    const { runId, source, executionIds } = await queried(world, [{}]);
    const made = await keepExample(
      world.deps,
      analyst,
      world.workspaceId,
      runId,
      example(source.id, executionIds[0] as string, 'submit'),
    );
    const found = await read(world, runId);
    expect(found.example).toEqual({ itemId: made.id, status: 'pending' });
    expect(found.proposals).toEqual([]);
    await approveKnowledgeVersion(world.deps, admin, world.workspaceId, made.id, made.versionId, {
      approvedVersionId: null,
    });
    expect((await read(world, runId)).example).toEqual({ itemId: made.id, status: 'approved' });
  });

  test('only a query the answer offers, as a query of its data source', async () => {
    const world = await createKnowledgeWorld(database);
    const { analyst } = world.people;
    const { runId, source, executionIds } = await queried(world, [{}, { cited: false }]);
    const keep = (input: Parameters<typeof keepExample>[4]) =>
      refused(keepExample(world.deps, analyst, world.workspaceId, runId, input));
    expect(await keep(example(source.id, executionIds[1] as string, 'submit'))).toBe(
      '404 NOT_FOUND',
    );
    expect(
      await keep({ ...example(source.id, executionIds[0] as string, 'submit'), type: 'term' }),
    ).toBe('404 NOT_FOUND');
    expect(await keep(example(source.id, executionIds[0] as string, 'approve'))).toBe(
      '403 FORBIDDEN',
    );
  });
});

describe('what stands under an answer about a definition that is not used', () => {
  test('says why on the definition, and that a proposal was sent back', async () => {
    const world = await createKnowledgeWorld(database);
    const source = await world.source();
    const made = await write(world, term('Order', { dataSourceId: source.id }));
    const runId = await answeredRun(world, world.people.analyst, { used: [made.versionId] });
    const proposal = await proposeKnowledge(
      world.deps,
      world.people.analyst,
      world.workspaceId,
      { type: 'term', title: 'Repeat buyer', body: 'Two orders.', confidence: 'low' },
      { agentRunId: runId },
    );
    await rejectKnowledgeVersion(
      world.db,
      world.people.admin,
      world.workspaceId,
      proposal.id,
      proposal.versionId,
      { note: 'Over which period?' },
    );
    await world.db
      .update(dataSources)
      .set({ repointedAt: sql`clock_timestamp()` })
      .where(eq(dataSources.id, source.id));
    const found = await read(world, runId);
    expect(found.used).toMatchObject([{ notUsed: { reason: 'database_changed' } }]);
    expect(found.proposals).toMatchObject([
      { status: 'rejected', reviewNote: 'Over which period?' },
    ]);
  });
});
