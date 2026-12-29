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
  saveKnowledgeVersion,
  startConversation,
} from '@datapilot/core';
import { agentRuns, organizationMembers, workspaceMembers } from '@datapilot/db';
import { eq } from 'drizzle-orm';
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

  return { db, place, owner, actor, deps, analyst, define, answered };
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

  test('are reviewed under the answer by those who may approve', async () => {
    const at = await world();
    const run = await at.answered();
    await propose(at, run.runId);
    thread(at.place, run.conversationId);
    await see(words.proposals);
    await press(k.review.approve);
    await see(k.states.approved);
    await found(words.askNew);
    absent(k.review.approve);
  });

  test('wait for an approver when the reader may not approve', async () => {
    const at = await world();
    const ann = await at.analyst();
    const run = await at.answered(ann.actor);
    await propose(at, run.runId);
    thread(at.place, run.conversationId, 'writer');
    await see('Repeat customer');
    await see(k.review.waits);
    absent(k.review.approve);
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
    await screen.findByLabelText(k.body, {}, { timeout: 5000 });
  });

  test('approvers read it beside the review queue, with a way to a new definition', async () => {
    const at = await world();
    const ann = await at.analyst();
    const run = await at.answered(ann.actor);
    thread(at.place, run.conversationId, 'writer');
    await press(feedback.wrong);
    type(feedback.note, 'Refunds are missing.');
    await press(feedback.reasons.missing);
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
