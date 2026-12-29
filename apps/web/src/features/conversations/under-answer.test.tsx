// Under an answer, against the real API: the definitions it used, correcting and teaching one,
// the proposals of the run, and “Was this right?”. Runs are written as finished: no model.
import '../../test/dom';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import {
  createKnowledge,
  createOrganization,
  createWorkspace,
  loadActor,
  proposeKnowledge,
  rejectKnowledgeVersion,
  saveKnowledgeVersion,
  startConversation,
} from '@datapilot/core';
import {
  agentRuns,
  allowedTables,
  dataSources,
  organizationMembers,
  queryExecutions,
  queryResults,
  schemaSnapshots,
  workspaceMembers,
} from '@datapilot/db';
import { createDataSource } from '@datapilot/db/testing';
import { eq, sql } from 'drizzle-orm';
import type { ReactNode } from 'react';
import { fill, I18nProvider } from '../../i18n';
import { en } from '../../i18n/en';
import { call } from '../../lib/api';
import { startApi } from '../../test/api';
import { dataDeps } from '../../test/data-deps';
import { cleanup, fireEvent, render, screen, waitFor, within } from '../../test/dom';
import { knowledgeAccess, knowledgeApi } from '../knowledge/api';
import { KnowledgeNew } from '../knowledge/editor';
import { KnowledgeList } from '../knowledge/list';
import type { Nav } from '../knowledge/nav';
import { ReviewQueue } from '../knowledge/review';
import { Thread } from './thread';

const words = en.conversations.used;
const feedback = en.conversations.feedback;
const k = en.knowledge;
let api: Awaited<ReturnType<typeof startApi>>;
beforeAll(async () => {
  api = await startApi();
}, 60_000);
afterEach(cleanup);
afterAll(async () => {
  await api?.stop();
}, 60_000);

const show = (node: ReactNode) => render(<I18nProvider initial="en">{node}</I18nProvider>);
const see = (text: string) => screen.findByText(text, { exact: false }, { timeout: 5000 });
const found = (name: string) => screen.findByRole('button', { name }, { timeout: 5000 });
/** A button that waits for what it needs is pressed once it has it. */
const press = async (name: string) => {
  const target = (await found(name)) as HTMLButtonElement;
  await waitFor(() => expect(target.disabled).toBe(false), { timeout: 5000 });
  fireEvent.click(target);
};
const absent = (name: string) => expect(screen.queryByRole('button', { name })).toBeNull();
const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;
const type = (label: string, text: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: text } });

const nav: Nav = {
  link: (to, children) => (
    <a href={`/${to.screen}/${to.itemId ?? ''}${to.feedbackId ? `?from=${to.feedbackId}` : ''}`}>
      {children}
    </a>
  ),
  go: () => {},
};

async function world() {
  const db = api.database.db;
  const owner = await api.signIn('Olivia Owner');
  const { id: organizationId } = await createOrganization(db, owner.userId, { name: 'Acme' });
  const actor = await loadActor(db, owner.userId, organizationId);
  const { id: workspaceId } = await createWorkspace(db, actor, { name: 'Sales' });
  const place = { organizationId, workspaceId };
  const deps = dataDeps(api.database).data;

  async function analyst() {
    const account = await api.signIn('Ann Analyst');
    const [member] = await db
      .insert(organizationMembers)
      .values({ organizationId, userId: account.userId, role: 'member' })
      .returning();
    await db
      .insert(workspaceMembers)
      .values({ organizationId, workspaceId, memberId: member?.id as string, role: 'analyst' });
    return { ...account, actor: await loadActor(db, account.userId, organizationId) };
  }

  const define = (title: string, body = 'Sales after refunds.') =>
    createKnowledge(deps, actor, workspaceId, { type: 'term', title, body, save: 'approve' });

  /** A finished answer of this person, resting on these versions. */
  async function answered(who = actor, used: string[] = []) {
    const { conversation, run } = await startConversation(
      { db, enqueue: async () => {} },
      who,
      workspaceId,
      'How much were net sales?',
    );
    await db
      .update(agentRuns)
      .set({
        status: 'completed',
        answer: 'root = Stack([a])\na = Text("Net sales were high.")',
        knowledgeVersionIds: used,
      })
      .where(eq(agentRuns.id, run.id));
    return { conversationId: conversation.id, runId: run.id };
  }

  /** A finished answer citing one query for each of these statements. */
  async function queried(who: typeof actor, ...queries: { sql: string; title?: string }[]) {
    const source = await createDataSource(db, { organizationId, workspaceId });
    const at = { organizationId, workspaceId, dataSourceId: source.id };
    await db.insert(schemaSnapshots).values({
      ...at,
      difference: {},
      objects: [
        {
          schema: 'shop',
          name: 'orders',
          kind: 'table',
          comment: null,
          rowEstimate: null,
          columns: [{ name: 'total', dataType: 'integer', nullable: true, comment: null }],
          primaryKey: [],
          foreignKeys: [],
        },
      ],
    });
    await db.insert(allowedTables).values({ ...at, schema: 'shop', name: 'orders', kind: 'table' });
    const run = await answered(who);
    const tables = [{ schema: 'shop', name: 'orders' }];
    const ids: string[] = [];
    const lines: string[] = [];
    for (const [index, query] of queries.entries()) {
      const [execution] = await db
        .insert(queryExecutions)
        .values({
          ...at,
          actorUserId: who.userId,
          sql: query.sql,
          tables,
          outcome: 'succeeded',
        })
        .returning();
      const executionId = execution?.id as string;
      ids.push(executionId);
      const [result] = await db
        .insert(queryResults)
        .values({
          ...at,
          executionId,
          actorUserId: who.userId,
          tables,
          columns: '[]',
          rows: '[]',
          truncated: false,
          expiresAt: new Date(Date.now() + 3_600_000),
        })
        .returning();
      const title = query.title ? `, null, ${JSON.stringify(query.title)}` : '';
      lines.push(`t${index} = DataTable("${result?.id}"${title})`);
    }
    const names = lines.map((line) => line.split(' ')[0]).join(', ');
    await db
      .update(agentRuns)
      .set({
        answer: [`root = Stack([${names}])`, ...lines].join('\n'),
        queryExecutionIds: ids,
      })
      .where(eq(agentRuns.id, run.runId));
    return { ...run, source };
  }

  return { db, place, owner, actor, deps, analyst, define, answered, queried };
}

const thread = (
  place: { organizationId: string; workspaceId: string },
  conversationId: string,
  role: 'approver' | 'writer' = 'approver',
) =>
  show(
    <Thread
      place={place}
      conversationId={conversationId}
      models={{ contacts: [] }}
      knowledge={{
        nav,
        access:
          role === 'approver'
            ? knowledgeAccess('owner', undefined, true)
            : knowledgeAccess('member', 'analyst', true),
      }}
      onChanged={() => {}}
      onDeleted={() => {}}
      newConversation={null}
    />,
  );

const asked = fill(words.evidenceQuestion, { question: 'How much were net sales?' });
const evidence = `${asked}\n${fill(words.evidenceAnswer, { statement: 'Net sales were high.' })}`;

describe('the definitions an answer used', () => {
  test('are listed with their trust line and a link, and say when they changed', async () => {
    const at = await world();
    const made = await at.define('Net sales');
    const run = await at.answered(at.actor, [made.versionId]);
    thread(at.place, run.conversationId);
    await see(words.title);
    await see('Approved by Olivia Owner');
    expect(screen.getByRole('link', { name: 'Net sales' }).getAttribute('href')).toBe(
      `/item/${made.id}`,
    );
    expect(screen.queryByText(words.changed)).toBeNull();
    absent(words.teach);
    cleanup();
    await saveKnowledgeVersion(at.deps, at.actor, at.place.workspaceId, made.id, {
      title: 'Net sales',
      body: 'Sales less tax.',
      save: 'approve',
      read: { approvedVersionId: made.versionId, openVersion: null },
    });
    thread(at.place, run.conversationId);
    await see(words.changed);
    await found(words.askNew);
  });

  test('corrected by an approver: present text, evidence, approved, asked again', async () => {
    const at = await world();
    const made = await at.define('Net sales');
    const run = await at.answered(at.actor, [made.versionId]);
    thread(at.place, run.conversationId);
    await press(words.correct);
    await screen.findByLabelText(k.body, {}, { timeout: 5000 });
    expect(value(k.body)).toBe('Sales after refunds.');
    expect(value(words.evidence)).toBe(evidence);
    await see(words.evidenceHint);
    absent(words.askNew);
    type(k.body, 'Sales after refunds, before tax.');
    await press(k.saveApprove);
    await see(words.approved);
    await see(words.changed);
    const item = await call(knowledgeApi(at.place)({ itemId: made.id }).get());
    expect(item.versions[0]).toMatchObject({
      status: 'approved',
      body: 'Sales after refunds, before tax.',
      evidence: { note: evidence },
    });
    await press(words.askNew);
    await waitFor(() =>
      expect(screen.getAllByText('How much were net sales?', { selector: 'p' })).toHaveLength(2),
    );
  });

  test('an analyst can only send the correction for review', async () => {
    const at = await world();
    const made = await at.define('Net sales');
    const ann = await at.analyst();
    const run = await at.answered(ann.actor, [made.versionId]);
    thread(at.place, run.conversationId, 'writer');
    await press(words.correct);
    await screen.findByLabelText(k.body, {}, { timeout: 5000 });
    absent(k.saveApprove);
    type(k.body, 'Sales after refunds, before tax.');
    await press(k.submit);
    await see(words.sent);
    absent(words.askNew);
  });

  test('when none was used, a new one is taught from the question', async () => {
    const at = await world();
    const run = await at.answered();
    thread(at.place, run.conversationId);
    await see(words.none);
    await press(words.teach);
    await screen.findByLabelText(k.name, {}, { timeout: 5000 });
    // It may be written for the whole organization, where this workspace's answer does not go.
    expect(value(words.evidence)).toBe(asked);
    type(k.name, 'Net sales');
    type(k.body, 'Sales after refunds.');
    await press(k.saveApprove);
    await see(words.approved);
    await found(words.askNew);
  });
});

describe('the proposals the run made', () => {
  const propose = async (at: Awaited<ReturnType<typeof world>>, runId: string) =>
    proposeKnowledge(
      at.deps,
      at.actor,
      at.place.workspaceId,
      { type: 'term', title: 'Repeat customer', body: 'Two orders.', confidence: 'medium' },
      { agentRunId: runId },
    );

  test('are one line, with a way to review it for those who may approve', async () => {
    const at = await world();
    const run = await at.answered();
    await propose(at, run.runId);
    thread(at.place, run.conversationId);
    await see(fill(words.proposed, { title: 'Repeat customer' }));
    expect(screen.getByRole('link', { name: words.review }).getAttribute('href')).toBe('/review/');
    absent(k.review.approve);
    absent(k.review.reject);
    expect(screen.queryByText('Two orders.')).toBeNull();
  });

  test('wait for an approver when the reader may not approve', async () => {
    const at = await world();
    const ann = await at.analyst();
    const run = await at.answered(ann.actor);
    await propose(at, run.runId);
    thread(at.place, run.conversationId, 'writer');
    await see(fill(words.proposed, { title: 'Repeat customer' }));
    await see(k.review.waits);
    expect(screen.queryByRole('link', { name: words.review })).toBeNull();
  });
});

describe('a correction', () => {
  test('starts with the meaning, and says what it is based on last', async () => {
    const at = await world();
    const made = await at.define('Net sales');
    const run = await at.answered(at.actor, [made.versionId]);
    thread(at.place, run.conversationId);
    await press(words.correct);
    const body = await screen.findByLabelText(k.body, {}, { timeout: 5000 });
    const basis = screen.getByLabelText(words.evidence);
    expect(body.compareDocumentPosition(basis) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  const draft = async (
    at: Awaited<ReturnType<typeof world>>,
    made: { id: string; versionId: string },
    who: typeof at.actor,
  ) =>
    saveKnowledgeVersion(at.deps, who, at.place.workspaceId, made.id, {
      title: 'Net sales',
      body: 'Unfinished words.',
      save: 'draft',
      read: { approvedVersionId: made.versionId, openVersion: null },
    });

  test('starts from the member’s own draft, and says so', async () => {
    const at = await world();
    const made = await at.define('Net sales');
    await draft(at, made, at.actor);
    const run = await at.answered(at.actor, [made.versionId]);
    thread(at.place, run.conversationId);
    await press(words.correct);
    await see(k.draft.own);
    expect(value(k.body)).toBe('Unfinished words.');
  });

  test('names whose draft is there before anything is typed', async () => {
    const at = await world();
    const made = await at.define('Net sales');
    const ann = await at.analyst();
    await draft(at, made, ann.actor);
    api.as(at.owner);
    const run = await at.answered(at.actor, [made.versionId]);
    thread(at.place, run.conversationId);
    await press(words.correct);
    await see(fill(k.draft.theirs, { name: 'Ann Analyst' }));
    expect(value(k.body)).toBe('Sales after refunds.');
  });

  test('says on opening that a change already waits', async () => {
    const at = await world();
    const made = await at.define('Net sales');
    await saveKnowledgeVersion(at.deps, at.actor, at.place.workspaceId, made.id, {
      title: 'Net sales',
      body: 'Sales less tax.',
      save: 'submit',
      read: { approvedVersionId: made.versionId, openVersion: null },
    });
    const run = await at.answered(at.actor, [made.versionId]);
    thread(at.place, run.conversationId);
    await press(words.correct);
    await see(fill(words.waiting, { name: 'Olivia Owner' }));
    screen.getByRole('link', { name: k.pendingOpen });
  });
});

describe('a right answer kept as an example', () => {
  const example = en.conversations.example;
  const sql = 'select sum(total) from shop.orders';
  const right = async () => press(feedback.right);
  const open = async () => {
    await press(example.title);
    await screen.findByLabelText(k.sql, {}, { timeout: 5000 });
  };

  test('by an approver: offered after “Right”, filled in, approved, not offered again', async () => {
    const at = await world();
    const run = await at.queried(at.actor, { sql });
    thread(at.place, run.conversationId);
    await found(feedback.right);
    absent(example.title);
    await right();
    await see(example.help);
    await open();
    expect(value(k.name)).toBe('How much were net sales?');
    expect(value(k.sql)).toBe(sql);
    expect(value(words.evidence)).toContain('How much were net sales?');
    expect(screen.queryByText(example.literals)).toBeNull();
    await press(k.saveApprove);
    await see(example.kept);
    absent(example.title);
    const [item] = await call(knowledgeApi(at.place).get({ query: {} }));
    expect(item).toMatchObject({ type: 'query', dataSourceId: run.source.id });
    cleanup();
    thread(at.place, run.conversationId);
    await see(example.kept);
    absent(example.title);
  });

  test('by an analyst: sent for review, and not offered again', async () => {
    const at = await world();
    const ann = await at.analyst();
    const run = await at.queried(ann.actor, { sql });
    thread(at.place, run.conversationId, 'writer');
    await right();
    await open();
    absent(k.saveApprove);
    await press(k.submit);
    await see(example.sent);
    cleanup();
    thread(at.place, run.conversationId, 'writer');
    await see(example.sent);
    absent(example.title);
  });

  test('one of several queries, the first chosen beforehand', async () => {
    const at = await world();
    const run = await at.queried(
      at.actor,
      { sql, title: 'Net sales' },
      { sql: 'select count(*) from shop.orders' },
    );
    thread(at.place, run.conversationId);
    await right();
    const choose = (await screen.findByLabelText(example.which)) as HTMLSelectElement;
    expect([...choose.options].map((each) => each.textContent)).toEqual([
      'Net sales',
      fill(example.numbered, { number: '2', tables: 'shop.orders' }),
    ]);
    expect(choose.selectedIndex).toBe(0);
    fireEvent.change(choose, { target: { value: choose.options[1]?.value } });
    await open();
    expect(value(k.sql)).toBe('select count(*) from shop.orders');
  });

  test('is not offered for an answer without a query', async () => {
    const at = await world();
    const run = await at.answered();
    thread(at.place, run.conversationId);
    await right();
    await see(feedback.saved);
    absent(example.title);
  });

  test('a title that exists is said, with a link to it', async () => {
    const at = await world();
    const run = await at.queried(at.actor, { sql });
    await createKnowledge(at.deps, at.actor, at.place.workspaceId, {
      type: 'query',
      title: 'How much were net sales?',
      body: 'Sales.',
      dataSourceId: run.source.id,
      details: { sql },
      save: 'approve',
    });
    thread(at.place, run.conversationId);
    await right();
    await open();
    await press(k.saveApprove);
    await see(k.conflict.title);
    await screen.findByRole('link', { name: k.conflict.open }, { timeout: 5000 });
  });

  test('long numbers without quotes are warned about, years and dates are not', async () => {
    const at = await world();
    const run = await at.queried(at.actor, {
      sql: 'select total from shop.orders where customer_id = 1103700123456',
    });
    thread(at.place, run.conversationId);
    await right();
    await open();
    await see(example.literals);
    type(
      k.sql,
      'select total from shop.orders_2024001 where y = 2024 and placed >= 20240701 and m = 202407',
    );
    expect(screen.queryByText(example.literals) === null).toBe(true);
    type(k.sql, 'select total from shop.orders where phone = 0812345678');
    await see(example.literals);
  });

  test('text values in the SQL are warned about, as long as they are there', async () => {
    const at = await world();
    const run = await at.queried(at.actor, {
      sql: "select total from shop.orders where customer = 'Somchai'",
    });
    thread(at.place, run.conversationId);
    await right();
    await open();
    await see(example.literals);
    type(
      k.sql,
      `select "it's", date_trunc('month', placed at time zone 'Asia/Bangkok') from shop.orders`,
    );
    expect(screen.queryByText(example.literals)).toBeNull();
  });
});

describe('“Was this right?”', () => {
  test('stored, changed, and the form says who reads the question', async () => {
    const at = await world();
    const run = await at.answered();
    thread(at.place, run.conversationId);
    await press(feedback.right);
    await see(feedback.saved);
    expect((await found(feedback.right)).getAttribute('aria-pressed')).toBe('true');
    await press(feedback.wrong);
    await see(feedback.shared);
    type(feedback.note, 'The tax is in it.');
    await press(feedback.reasons.table_filter);
    await press(feedback.send);
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: feedback.wrong }).getAttribute('aria-pressed'),
      ).toBe('true'),
    );
    cleanup();
    thread(at.place, run.conversationId);
    await see(fill(feedback.said, { reason: feedback.reasons.table_filter }));
  });

  test('“the wrong definition” leads to correcting it', async () => {
    const at = await world();
    const made = await at.define('Net sales');
    const run = await at.answered(at.actor, [made.versionId]);
    thread(at.place, run.conversationId);
    await press(feedback.wrong);
    await press(feedback.reasons.definition);
    // Choosing alone sends nothing: the note and Send come after.
    expect(screen.queryByLabelText(k.body)).toBeNull();
    await press(feedback.send);
    await screen.findByLabelText(k.body, {}, { timeout: 5000 });
    expect(document.activeElement?.textContent).toBe(
      fill(words.correctTitle, { title: 'Net sales' }),
    );
  });

  test('approvers read it beside the review queue, with a way to a new definition', async () => {
    const at = await world();
    const ann = await at.analyst();
    const run = await at.answered(ann.actor);
    thread(at.place, run.conversationId, 'writer');
    await press(feedback.wrong);
    await press(feedback.reasons.missing);
    type(feedback.note, 'Refunds are missing.');
    await press(feedback.send);
    await see(feedback.saved);
    cleanup();

    const queue = (role: 'approver' | 'writer') =>
      show(
        <ReviewQueue
          place={at.place}
          nav={nav}
          access={
            role === 'approver'
              ? knowledgeAccess('owner', undefined, true)
              : knowledgeAccess('member', 'analyst', true)
          }
        />,
      );
    queue('writer');
    await see(k.review.none);
    expect(screen.queryByText(k.feedback.title)).toBeNull();
    cleanup();

    api.as(at.owner);
    // With nothing waiting for review, the list still leads there.
    show(
      <KnowledgeList
        place={at.place}
        nav={nav}
        access={knowledgeAccess('owner', undefined, true)}
      />,
    );
    const way = await screen.findByRole('link', { name: k.feedback.title }, { timeout: 5000 });
    expect(way.getAttribute('href')).toBe('/review/');
    cleanup();
    queue('approver');
    const list = (await see(k.feedback.title)).closest('section') as HTMLElement;
    await within(list).findByText('Refunds are missing.', {}, { timeout: 5000 });
    within(list).getByText('How much were net sales?', { exact: false });
    within(list).getByText('Ann Analyst', { exact: false });
    const link = within(list).getByRole('link', { name: k.feedback.write });
    const feedbackId = new URL(link.getAttribute('href') ?? '', 'http://x').searchParams.get(
      'from',
    );
    cleanup();

    show(
      <KnowledgeNew
        place={at.place}
        nav={nav}
        access={knowledgeAccess('owner', undefined, true)}
        feedbackId={feedbackId ?? ''}
      />,
    );
    await see('Refunds are missing.');
    await see('How much were net sales?');
  });
});

describe('under an answer, what is no longer used or was turned down', () => {
  test('a definition written for another database says so', async () => {
    const at = await world();
    const run = await at.queried(at.actor, { sql: 'select total from shop.orders' });
    const made = await createKnowledge(at.deps, at.actor, at.place.workspaceId, {
      type: 'term',
      title: 'Total',
      body: 'The sum.',
      dataSourceId: run.source.id,
      save: 'approve',
    });
    await at.db
      .update(agentRuns)
      .set({ knowledgeVersionIds: [made.versionId] })
      .where(eq(agentRuns.id, run.runId));
    await at.db
      .update(dataSources)
      .set({ repointedAt: sql`clock_timestamp()` })
      .where(eq(dataSources.id, run.source.id));
    thread(at.place, run.conversationId);
    await see(k.notUsed.database_changed);
  });

  test('a proposal sent back with a note says “sent back”, not “rejected”', async () => {
    const at = await world();
    const run = await at.answered();
    const made = await proposeKnowledge(
      at.deps,
      at.actor,
      at.place.workspaceId,
      { type: 'term', title: 'Repeat customer', body: 'Two orders.', confidence: 'medium' },
      { agentRunId: run.runId },
    );
    await rejectKnowledgeVersion(at.db, at.actor, at.place.workspaceId, made.id, made.versionId, {
      note: 'Over which period?',
    });
    thread(at.place, run.conversationId);
    await see(k.states.sentBack);
    expect(screen.queryByText(k.states.rejected)).toBeNull();
  });
});
