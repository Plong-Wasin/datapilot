// The knowledge screens against the real API, one failure and permission state at a time.
import './dom';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import {
  createOrganization,
  createWorkspace,
  loadActor,
  proposeKnowledge,
  saveAnswerFeedback,
  startConversation,
} from '@datapilot/core';
import {
  agentRuns,
  allowedTables,
  dataSources,
  organizationMembers,
  schemaSnapshots,
  workspaceMembers,
} from '@datapilot/db';
import { createDataSource } from '@datapilot/db/testing';
import { eq, sql } from 'drizzle-orm';
import type { ReactNode } from 'react';
import {
  getItem,
  knowledgeAccess,
  knowledgeApi,
  type Place,
  readOf,
} from '../features/knowledge/api';
import { KnowledgeEdit, KnowledgeNew } from '../features/knowledge/editor';
import { KnowledgeItem } from '../features/knowledge/item';
import { KnowledgeList } from '../features/knowledge/list';
import type { Nav, Target } from '../features/knowledge/nav';
import { ReviewQueue } from '../features/knowledge/review';
import { SourceCheck } from '../features/knowledge/waiting';
import { fill, I18nProvider } from '../i18n';
import { en } from '../i18n/en';
import { call } from '../lib/api';
import { startApi } from './api';
import { dataDeps } from './data-deps';
import { cleanup, fireEvent, render, screen, waitFor, within } from './dom';

const words = en.knowledge;
let api: Awaited<ReturnType<typeof startApi>>;
beforeAll(async () => {
  api = await startApi();
}, 60_000);
afterEach(cleanup);
afterAll(async () => {
  await api?.stop();
}, 60_000);

const show = (node: ReactNode) => render(<I18nProvider initial="en">{node}</I18nProvider>);
const see = (text: string) =>
  screen
    .findAllByText(text, { exact: false }, { timeout: 4000 })
    .then((all) => all[0] as HTMLElement);
const button = (name: string) => screen.getByRole('button', { name });
const found = (name: string) => screen.findByRole('button', { name }, { timeout: 5000 });
const press = async (name: string) => fireEvent.click(await found(name));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const choose = (label: string, option: string) => {
  const select = screen.getByLabelText(label) as HTMLSelectElement;
  const match = [...select.options].find((each) => each.text === option);
  if (!match) throw new Error(`no option ${option} in ${label}`);
  fireEvent.change(select, { target: { value: match.value } });
};
const absent = (name: string) => expect(screen.queryByRole('button', { name })).toBeNull();

/** Records where a screen sends its reader. */
function nav() {
  const went: Target[] = [];
  const value: Nav = {
    link: (to, children) => (
      <a href={`/${to.screen}/${to.itemId ?? ''}`} data-scope={to.place.workspaceId ?? 'org'}>
        {children}
      </a>
    ),
    go: (to) => went.push(to),
  };
  return { value, went };
}

/** What a route fills in by default, and the typed client still asks for. */
const empty = { details: {}, references: [], evidence: {} };

async function world() {
  const db = api.database.db;
  const owner = await api.signIn('Olivia Owner');
  const { id: organizationId } = await createOrganization(db, owner.userId, { name: 'Acme' });
  const actor = await loadActor(db, owner.userId, organizationId);
  const { id: workspaceId } = await createWorkspace(db, actor, { name: 'Sales' });
  async function join(name: string, role?: 'admin' | 'analyst' | 'viewer') {
    const account = await api.signIn(name);
    const [member] = await db
      .insert(organizationMembers)
      .values({ organizationId, userId: account.userId, role: 'member' })
      .returning();
    if (!member) throw new Error('no member');
    if (role) {
      await db
        .insert(workspaceMembers)
        .values({ organizationId, workspaceId, memberId: member.id, role });
    }
    return account;
  }
  const people = {
    owner,
    admin: await join('Wan Admin', 'admin'),
    analyst: await join('Ann Analyst', 'analyst'),
    viewer: await join('Vic Viewer', 'viewer'),
    outsider: await join('Out Sider'),
  };
  const place: Place = { organizationId, workspaceId };

  const source = await createDataSource(db, { organizationId, workspaceId, name: 'Shop' });
  const columns = { organizationId, workspaceId, dataSourceId: source.id };
  const column = (name: string) => ({ name, dataType: 'text', nullable: true, comment: null });
  const table = (names: string[]) => ({
    schema: 'shop',
    name: 'orders',
    kind: 'table' as const,
    comment: null,
    rowEstimate: null,
    columns: names.map(column),
    primaryKey: ['id'],
    foreignKeys: [],
  });
  const snapshot = (names: string[]) =>
    db
      .insert(schemaSnapshots)
      .values({ ...columns, objects: [table(names)], difference: {}, createdAt: new Date() });
  await snapshot(['id', 'total']);
  await db
    .insert(allowedTables)
    .values({ ...columns, schema: 'shop', name: 'orders', kind: 'table' });

  const access = {
    owner: knowledgeAccess('owner', undefined, true),
    admin: knowledgeAccess('member', 'admin', true),
    analyst: knowledgeAccess('member', 'analyst', true),
    viewer: knowledgeAccess('member', 'viewer', true),
  };
  const as = (who: keyof typeof people) => api.as(people[who]);

  async function add(
    title: string,
    more: Record<string, unknown> = {},
    who: keyof typeof people = 'admin',
  ) {
    as(who);
    return call(
      knowledgeApi(place).post({
        type: 'term',
        title,
        body: 'What it means.',
        save: 'approve',
        ...empty,
        ...more,
      }),
    );
  }

  /** As a run of the analyst would. */
  async function propose(title: string, body = 'What DataPilot found.') {
    const loaded = await loadActor(db, people.analyst.userId, organizationId);
    return proposeKnowledge(
      dataDeps(api.database).data,
      loaded,
      workspaceId,
      {
        type: 'term',
        title,
        body,
        confidence: 'medium',
        reason: 'People ask for it often.',
        impact: 'Questions about sales.',
        evidence: { note: 'Seen in the order totals.' },
      },
      { discoveryId: crypto.randomUUID() },
    );
  }

  return {
    place,
    organization: { organizationId } as Place,
    analystId: people.analyst.userId as string,
    source,
    access,
    as,
    add,
    propose,
    snapshot,
    closeTables: () => db.delete(allowedTables).where(eq(allowedTables.dataSourceId, source.id)),
  };
}

type World = Awaited<ReturnType<typeof world>>;

const list = (at: World, who: keyof World['access'], to = nav()) => {
  at.as(who);
  return show(<KnowledgeList place={at.place} access={at.access[who]} nav={to.value} />);
};
const item = (at: World, who: keyof World['access'], itemId: string, to = nav()) => {
  at.as(who);
  show(<KnowledgeItem place={at.place} itemId={itemId} access={at.access[who]} nav={to.value} />);
  return to;
};
const create = (at: World, who: keyof World['access'], to = nav()) => {
  at.as(who);
  show(<KnowledgeNew place={at.place} access={at.access[who]} nav={to.value} />);
  return to;
};
const review = (at: World, who: keyof World['access']) => {
  at.as(who);
  return show(<ReviewQueue place={at.place} access={at.access[who]} nav={nav().value} />);
};

const readNow = async (place: Place, id: string) => readOf(await getItem(place, id));

describe('the list', () => {
  test('with nothing written, offers a writer to write the first term', async () => {
    const at = await world();
    list(at, 'analyst');
    await see(words.empty);
    expect(screen.getByRole('link', { name: words.writeFirst })).toBeDefined();
  });

  test('with nothing approved, tells a viewer who writes it and offers nothing', async () => {
    const at = await world();
    await at.add('Still a draft', { save: 'draft' });
    list(at, 'viewer');
    await see(words.emptyReader);
    expect(screen.queryByRole('link', { name: words.writeFirst })).toBeNull();
    expect(screen.queryByText('Still a draft')).toBeNull();
  });

  test('filters by text, type, state and where it applies', async () => {
    const at = await world();
    await at.add('Net sales');
    await at.add('Refund rule', { type: 'rule', save: 'submit' });
    await at.add('Shop word', { dataSourceId: at.source.id });
    list(at, 'admin');
    await see('Net sales');
    expect(screen.getByText(fill(words.reviewLink, { count: '1' }))).toBeDefined();
    type(words.filterText, 'refund');
    expect(screen.queryByText('Net sales')).toBeNull();
    type(words.filterText, '');
    choose(words.filterType, words.types.rule);
    expect(screen.queryByText('Net sales')).toBeNull();
    choose(words.filterType, words.all);
    choose(words.filterState, words.states.pending);
    expect(screen.queryByText('Net sales')).toBeNull();
    choose(words.filterState, words.all);
    choose(words.filterWhere, fill(words.oneSource, { name: 'Shop' }));
    expect(screen.queryByText('Net sales')).toBeNull();
    expect(screen.getByText('Shop word')).toBeDefined();
    type(words.filterText, 'nothing like it');
    await see(words.noMatch);
  });

  test('a load that fails can be tried again', async () => {
    const at = await world();
    at.as('admin');
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response('{}', { status: 500 })) as unknown as typeof fetch;
    try {
      show(<KnowledgeList place={at.place} access={at.access.admin} nav={nav().value} />);
      await found(en.app.retry);
    } finally {
      globalThis.fetch = real;
    }
    fireEvent.click(button(en.app.retry));
    await see(words.empty);
  });

  test('to someone with no role here, does not say the workspace exists', async () => {
    const at = await world();
    const outsider = await api.signIn('Nobody');
    api.as(outsider);
    show(<KnowledgeList place={at.place} access={at.access.viewer} nav={nav().value} />);
    await see(en.errors.notFoundTitle);
  });
});

describe('writing', () => {
  test('a first term is written and approved without any of the system’s words', async () => {
    const at = await world();
    const to = create(at, 'admin');
    await found(words.saveApprove);
    const text = document.body.textContent ?? '';
    for (const word of ['scope', 'version', 'origin', 'reference']) {
      expect(text.toLowerCase()).not.toContain(word);
    }
    expect(screen.getByLabelText(words.where)).toBeDefined();
    type(words.name, 'net sales');
    type(words.body, 'Sales after refunds.');
    await press(words.saveApprove);
    await waitFor(() => expect(to.went[0]?.screen).toBe('item'));
  });

  test('says what is missing, and refuses a link', async () => {
    const at = await world();
    create(at, 'analyst');
    await press(words.submit);
    expect((await screen.findAllByText(en.fields.required)).length).toBe(2);
    type(words.body, 'See www.example.com');
    await press(words.submit);
    await see(words.noLinks);
  });

  test('an analyst is offered no approval, and no organization', async () => {
    const at = await world();
    create(at, 'analyst');
    await found(words.submit);
    absent(words.saveApprove);
    expect(screen.queryByRole('option', { name: words.whole })).toBeNull();
  });

  test('a viewer is told there is no permission', async () => {
    const at = await world();
    create(at, 'viewer');
    await see(en.errors.noPermissionTitle);
  });

  test('a refused statement shows why', async () => {
    const at = await world();
    create(at, 'admin');
    await found(words.saveApprove);
    choose(words.type, words.types.query);
    await press(words.saveApprove);
    await see(words.sqlNeedsSource);
    await screen.findByRole('option', { name: fill(words.oneSource, { name: 'Shop' }) });
    choose(words.where, fill(words.oneSource, { name: 'Shop' }));
    type(words.name, 'All orders');
    type(words.body, 'Every order.');
    type(words.sql, 'delete from shop.orders');
    await press(words.saveApprove);
    await see(words.sqlRefusals.not_select as string);
  });

  test('a name that is taken is resolved by changing the one that is there', async () => {
    const at = await world();
    const { id } = await at.add('Net sales', { body: 'Sales before refunds.' });
    const to = create(at, 'admin');
    await found(words.saveApprove);
    type(words.name, 'net  SALES');
    type(words.body, 'Sales after refunds.');
    await press(words.saveApprove);
    await see(words.conflict.title);
    await see('before');
    await press(words.conflict.useExisting);
    await waitFor(() => expect(to.went[0]).toMatchObject({ screen: 'item', itemId: id }));
    cleanup();
    item(at, 'viewer', id);
    await see('Sales after refunds.');
  });

  test('changing the one that is there keeps what was not written again', async () => {
    const at = await world();
    const { id } = await at.add('Net sales', {
      type: 'metric',
      dataSourceId: at.source.id,
      details: { unit: 'baht', sql: 'select total from shop.orders' },
    });
    const to = create(at, 'admin');
    await found(words.saveApprove);
    await screen.findByRole('option', { name: fill(words.oneSource, { name: 'Shop' }) });
    choose(words.where, fill(words.oneSource, { name: 'Shop' }));
    choose(words.type, words.types.metric);
    type(words.name, 'net  SALES');
    type(words.body, 'Sales after refunds.');
    await press(words.saveApprove);
    await press(words.conflict.useExisting);
    await waitFor(() => expect(to.went[0]?.screen).toBe('item'));
    const item = await call(knowledgeApi(at.place)({ itemId: id }).get());
    const [newest] = item.versions;
    expect(newest).toMatchObject({
      title: 'Net sales',
      body: 'Sales after refunds.',
      details: { unit: 'baht', sql: 'select total from shop.orders' },
    });
    expect(newest?.references.filter((each) => !each.fromSql).map((each) => each.table)).toEqual([
      'orders',
    ]);
  });

  test('a name that is taken can be changed instead', async () => {
    const at = await world();
    await at.add('Margin');
    create(at, 'admin');
    await found(words.saveApprove);
    type(words.name, 'Margin');
    type(words.body, 'Mine.');
    await press(words.saveApprove);
    await press(words.conflict.rename);
    expect(screen.queryByText(words.conflict.title)).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText(words.name));
  });

  test('another person’s waiting change is linked, not overwritten', async () => {
    const at = await world();
    const { id } = await at.add('Margin');
    at.as('analyst');
    await call(
      knowledgeApi(at.place)({ itemId: id }).versions.post({
        ...empty,
        title: 'Margin',
        body: 'Analyst wording.',
        save: 'submit',
        read: await readNow(at.place, id),
      }),
    );
    at.as('admin');
    show(<KnowledgeEdit place={at.place} itemId={id} access={at.access.admin} nav={nav().value} />);
    await found(words.saveApprove);
    await press(words.saveApprove);
    await see(en.errors.KNOWLEDGE_PENDING);
    expect(screen.getAllByRole('link', { name: words.pendingOpen })).toHaveLength(2);
  });
});

describe('saving what was read', () => {
  test('a refused save keeps what was typed and shows what is there now', async () => {
    const at = await world();
    const { id } = await at.add('Margin', { body: 'First words.' });
    at.as('admin');
    show(<KnowledgeEdit place={at.place} itemId={id} access={at.access.admin} nav={nav().value} />);
    await found(words.saveApprove);
    type(words.body, 'My words.');
    await call(
      knowledgeApi(at.place)({ itemId: id }).versions.post({
        ...empty,
        title: 'Margin',
        body: 'Their words.',
        save: 'approve',
        read: await readNow(at.place, id),
      }),
    );
    await press(words.saveApprove);
    await see(words.moved.help);
    expect(screen.getByText(words.moved.there)).toBeDefined();
    expect((screen.getByLabelText(words.body) as HTMLTextAreaElement).value).toBe('My words.');
    expect(document.body.textContent).toContain('Their');
    // Having seen it, they may put theirs over it.
    await press(words.saveApprove);
    await waitFor(async () =>
      expect((await getItem(at.place, id)).versions[0]?.body).toBe('My words.'),
    );
  });
});

describe('one item', () => {
  test('shows who approved it, and a viewer can change nothing', async () => {
    const at = await world();
    const { id } = await at.add('Net sales');
    item(at, 'viewer', id);
    await see('Approved by Wan Admin on');
    for (const name of [words.deprecate, words.remove, words.history.restore]) absent(name);
    expect(screen.queryByRole('link', { name: words.edit })).toBeNull();
  });

  test('that does not exist says so', async () => {
    const at = await world();
    item(at, 'admin', crypto.randomUUID());
    await see(en.errors.notFoundTitle);
  });

  test('that names a removed column or a closed table says so to its approver', async () => {
    const at = await world();
    const { id } = await at.add('Order total', {
      dataSourceId: at.source.id,
      references: [{ schema: 'shop', table: 'orders', column: 'total' }],
    });
    await at.snapshot(['id']);
    item(at, 'admin', id);
    await see(fill(words.notUsed.column_removed, { column: 'shop.orders.total' }));
    cleanup();
    await at.closeTables();
    item(at, 'admin', id);
    await see(words.hidden);
  });

  test('is marked as no longer true and made true again', async () => {
    const at = await world();
    const { id } = await at.add('Net sales');
    item(at, 'admin', id);
    await press(words.deprecate);
    await press(words.deprecateConfirm);
    await see(words.deprecatedNote);
    await press(words.reactivate);
    await see('Approved by Wan Admin on');
  });

  test('never approved, is deleted by its approver only', async () => {
    const at = await world();
    const { id } = await at.add('A draft', { save: 'draft' });
    item(at, 'analyst', id);
    await see('A draft');
    await found(words.history.submit);
    absent(words.remove);
    cleanup();
    const to = item(at, 'admin', id);
    await press(words.remove);
    await press(words.removeConfirm);
    await waitFor(() => expect(to.went[0]?.screen).toBe('list'));
  });

  test('compares two versions and restores the older one', async () => {
    const at = await world();
    const { id } = await at.add('Net sales', { body: 'Sales before refunds.' });
    at.as('admin');
    await call(
      knowledgeApi(at.place)({ itemId: id }).versions.post({
        ...empty,
        title: 'Net sales',
        body: 'Sales after refunds.',
        save: 'approve',
        read: await readNow(at.place, id),
      }),
    );
    item(at, 'admin', id);
    await see(words.history.compare);
    expect(document.querySelector('del')?.textContent).toBe('before');
    expect(document.querySelector('ins')?.textContent).toBe('after');
    await press(fill(words.history.restoreNamed, { number: '1' }));
    await press(words.history.restoreConfirm);
    expect(
      (await screen.findAllByText(fill(words.history.row, { number: '3' }), { exact: false }))
        .length,
    ).toBeGreaterThan(0);
  });
});

describe('the review queue', () => {
  test('shows why, what it affects and what it rests on; the reviewer edits and approves', async () => {
    const at = await world();
    const { id } = await at.propose('Active customer', 'Ordered in 90 days.');
    review(at, 'admin');
    await see('People ask for it often.');
    await see('Questions about sales.');
    await see('Seen in the order totals.');
    // Found by a discovery, not while somebody asked.
    await see(fill(words.history.byDiscovery, { name: 'Ann Analyst' }));
    await see(fill(words.review.confidence, { level: words.review.levels.medium }));
    await press(words.review.editFirst);
    type(words.body, 'Ordered in 60 days.');
    await press(words.approveWithEdit);
    await see(words.review.none);
    cleanup();
    item(at, 'viewer', id);
    await see('Ordered in 60 days.');
  });

  test('marks what a change would alter', async () => {
    const at = await world();
    const { id } = await at.add('Margin', { body: 'Price minus cost.' });
    at.as('analyst');
    await call(
      knowledgeApi(at.place)({ itemId: id }).versions.post({
        ...empty,
        title: 'Margin',
        body: 'Price minus shipping.',
        save: 'submit',
        read: await readNow(at.place, id),
      }),
    );
    review(at, 'admin');
    await see(words.difference.before);
    expect(document.querySelector('del')?.textContent).toBe('cost');
    expect(document.querySelector('ins')?.textContent).toBe('shipping');
    await press(words.review.approve);
    await see(words.review.none);
  });

  test('rejects after saying what it means', async () => {
    const at = await world();
    await at.propose('Churn');
    review(at, 'admin');
    await press(words.review.reject);
    await see(words.review.rejectConsequence);
    await press(words.review.rejectConfirm);
    await see(words.review.none);
  });

  test('sends back only with a note', async () => {
    const at = await world();
    const { id } = await at.propose('Basket');
    review(at, 'admin');
    await press(words.review.sendBack);
    await press(words.review.sendBack);
    await see(words.review.noteNeeded);
    type(words.review.note, 'Say which orders count.');
    await press(words.review.sendBack);
    await see(words.review.none);
    cleanup();
    item(at, 'analyst', id);
    await see(fill(words.history.note, { note: 'Say which orders count.' }));
  });

  test('an analyst reads it and is told who decides', async () => {
    const at = await world();
    await at.propose('Basket');
    review(at, 'analyst');
    await see(words.review.waits);
    for (const name of [words.review.approve, words.review.reject, words.review.sendBack]) {
      absent(name);
    }
  });

  test('a viewer is told there is no permission', async () => {
    const at = await world();
    review(at, 'viewer');
    await see(en.errors.noPermissionTitle);
  });

  test('a change that moved since it was read is refused and read again', async () => {
    const at = await world();
    const { id } = await at.propose('Basket');
    review(at, 'admin');
    await found(words.review.approve);
    const [entry] = (await call(knowledgeApi(at.place)({ itemId: id }).get())).versions;
    await call(
      knowledgeApi(at.place)({ itemId: id })
        .versions({ versionId: entry?.id ?? '' })
        .reject.post({}),
    );
    await press(words.review.approve);
    await see(en.errors.KNOWLEDGE_MOVED);
    await press(words.review.reload);
    await see(words.review.none);
  });
});

describe('knowledge of the whole organization', () => {
  test('is written by an owner from a workspace, and linked to the organization', async () => {
    const at = await world();
    const to = create(at, 'owner');
    await found(words.saveApprove);
    choose(words.where, words.whole);
    expect(screen.queryByText(words.tables)).toBeNull();
    type(words.name, 'Fiscal year');
    type(words.body, 'Starts in October.');
    await press(words.saveApprove);
    await waitFor(() => expect(to.went[0]?.screen).toBe('item'));
    expect(to.went[0]?.place.workspaceId).toBeUndefined();
    cleanup();
    list(at, 'viewer');
    const link = within(await see('Fiscal year').then((each) => each.closest('a') as HTMLElement));
    expect(link.getByText(words.whole, { exact: false })).toBeDefined();
    expect(screen.getByRole('link', { name: /Fiscal year/ }).dataset.scope).toBe('org');
  });
});

const WS_SHOP = () => fill(words.oneSource, { name: 'Shop' });
const fold = (name: string) => screen.getByText(name).closest('details') as HTMLDetailsElement;

describe('what a decision says before it is made', () => {
  test('marking as no longer true names the item and where it applies, on its own button', async () => {
    const at = await world();
    const { id } = await at.add('ยอดขายสุทธิ');
    item(at, 'admin', id);
    await press(words.deprecate);
    await see(fill(words.deprecateConsequence, { name: 'ยอดขายสุทธิ', where: words.thisWorkspace }));
    expect(words.deprecateConfirm).toBe(words.deprecate);
    await press(words.deprecateConfirm);
    await see(words.deprecatedNote);
  });

  test('a change shows every field, marked changed or unchanged', async () => {
    const at = await world();
    const { id } = await at.add('ยอดขาย', {
      type: 'metric',
      dataSourceId: at.source.id,
      details: { unit: 'บาท', sql: 'select total from shop.orders' },
    });
    at.as('analyst');
    await call(
      knowledgeApi(at.place)({ itemId: id }).versions.post({
        ...empty,
        title: 'ยอดขาย',
        body: 'ยอดหลังหักเงินคืน',
        details: { unit: 'บาท', sql: 'select total from shop.orders' },
        save: 'submit',
        read: await readNow(at.place, id),
      }),
    );
    review(at, 'admin');
    await see(words.difference.before);
    const marks = [...document.querySelectorAll('[data-field]')].map((each) => [
      each.getAttribute('data-field'),
      each.querySelector('[data-mark]')?.textContent,
    ]);
    const { changed, unchanged } = words.difference;
    expect(marks).toEqual([
      ['title', unchanged],
      ['body', changed],
      ['unit', unchanged],
      ['sql', unchanged],
      ['tables', unchanged],
    ]);
    await see('select total from shop.orders');
  });

  test('a clash of names says per field what is replaced and what is kept', async () => {
    const at = await world();
    await at.add('กำไร', { type: 'metric', dataSourceId: at.source.id, details: { unit: 'บาท' } });
    create(at, 'admin');
    await found(words.saveApprove);
    await screen.findByRole('option', { name: WS_SHOP() });
    choose(words.where, WS_SHOP());
    choose(words.type, words.types.metric);
    type(words.name, 'กำไร');
    type(words.body, 'ราคาลบต้นทุน');
    await press(words.saveApprove);
    await see(words.conflict.title);
    await see('What it means.');
    const mark = (field: string) =>
      document.querySelector(`[data-field="${field}"] [data-mark]`)?.textContent;
    expect(mark('body')).toBe(words.difference.replaced);
    expect(mark('unit')).toBe(words.difference.kept);
    expect(mark('title')).toBe(words.difference.kept);
  });
});

describe('send back and reject', () => {
  test('are told apart in the versions, and only what was sent back can be started again', async () => {
    const at = await world();
    const sent = await at.propose('ตะกร้า');
    const refused = await at.propose('ลูกค้าหาย');
    at.as('admin');
    for (const [made, note] of [
      [sent, 'บอกว่านับคำสั่งซื้อไหน'],
      [refused, undefined],
    ] as const) {
      const [version] = (await call(knowledgeApi(at.place)({ itemId: made.id }).get())).versions;
      await call(
        knowledgeApi(at.place)({ itemId: made.id })
          .versions({ versionId: version?.id ?? '' })
          .reject.post(note ? { note } : {}),
      );
    }
    item(at, 'admin', sent.id);
    await see(words.states.sentBack);
    expect(screen.getByRole('link', { name: words.startAgain })).toBeDefined();
    cleanup();
    item(at, 'admin', refused.id);
    await see(words.states.rejected);
    expect(screen.queryByRole('link', { name: words.startAgain })).toBeNull();
    cleanup();
    list(at, 'admin');
    await see('ตะกร้า');
    const row = (name: string) => screen.getByText(name).closest('a')?.textContent;
    expect(row('ตะกร้า')).toContain(words.states.sentBack);
    expect(row('ลูกค้าหาย')).toContain(words.states.rejected);
  });
});

describe('the queue', () => {
  test('says for each row whether it is new or a change, and by whom', async () => {
    const at = await world();
    const { id } = await at.add('กำไร');
    at.as('analyst');
    await call(
      knowledgeApi(at.place)({ itemId: id }).versions.post({
        ...empty,
        title: 'กำไร',
        body: 'ใหม่',
        save: 'submit',
        read: await readNow(at.place, id),
      }),
    );
    await at.propose('ตะกร้า');
    review(at, 'admin');
    const rows = within(await screen.findByRole('navigation', { name: words.review.list }));
    const row = (name: string) => rows.getByText(name).closest('a')?.textContent;
    expect(row('กำไร')).toContain(words.review.change);
    expect(row('กำไร')).toContain(fill(words.history.byPerson, { name: 'Ann Analyst' }));
    expect(row('ตะกร้า')).toContain(words.review.newItem);
    expect(row('ตะกร้า')).toContain(fill(words.history.byDiscovery, { name: 'Ann Analyst' }));
  });

  test('on a phone is a page of its own that leads to the change', async () => {
    const at = await world();
    const { id } = await at.propose('ตะกร้า');
    const to = nav();
    at.as('admin');
    const shown = show(<ReviewQueue place={at.place} access={at.access.admin} nav={to.value} />);
    const queue = await screen.findByRole('navigation', { name: words.review.list });
    const change = (await found(words.review.approve)).closest('[data-change]') as HTMLElement;
    expect(queue.className).not.toContain('hidden');
    expect(change.className.split(' ')).toContain('hidden');
    expect(within(queue).getByRole('link').getAttribute('href')).toBe(`/review/${id}`);
    shown.unmount();
    show(<ReviewQueue place={at.place} access={at.access.admin} nav={to.value} selected={id} />);
    const open = (await found(words.review.approve)).closest('[data-change]') as HTMLElement;
    expect(open.className.split(' ')).not.toContain('hidden');
    expect(screen.getByRole('navigation', { name: words.review.list }).className).toContain(
      'hidden md:block',
    );
  });
});

describe('a refusal in the reader’s language', () => {
  test('stands under the SQL field with the name as data, and goes when the SQL is edited', async () => {
    const at = await world();
    create(at, 'admin');
    await found(words.saveApprove);
    await screen.findByRole('option', { name: WS_SHOP() });
    choose(words.where, WS_SHOP());
    choose(words.type, words.types.query);
    type(words.name, 'ความลับ');
    type(words.body, 'ไม่ควรอ่านได้');
    type(words.sql, 'select token from shop.secrets');
    await press(words.saveApprove);
    const said = fill(words.sqlRefusals.table_not_allowed as string, { name: 'shop.secrets' });
    await see(said);
    const field = screen.getByLabelText(words.sql);
    expect(
      document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toContain(said);
    type(words.sql, 'select total from shop.orders');
    expect(screen.queryByText(said)).toBeNull();
  });

  test('has a sentence in both languages for every refusal of the guard and of a table', async () => {
    const { refusalReasons } = await import(
      '../../../../packages/connectors/src/guard/messages.ts'
    );
    const { th } = await import('../i18n/th');
    for (const t of [en, th]) {
      expect(Object.keys(t.knowledge.sqlRefusals).sort()).toEqual([...refusalReasons].sort());
      expect(Object.keys(t.knowledge.referenceRefusals).sort()).toEqual([
        'not_in_schema',
        'other_source',
        'source_missing',
      ]);
    }
  });
});

describe('a proposal’s reason', () => {
  test('is shown once, as what it is based on', async () => {
    const at = await world();
    const loaded = await loadActor(api.database.db, at.analystId, at.place.organizationId);
    const said = 'ชื่อคอลัมน์ตรงกับคีย์หลัก';
    await proposeKnowledge(
      dataDeps(api.database).data,
      loaded,
      at.place.workspaceId ?? '',
      { type: 'term', title: 'ลูกค้า', body: said, reason: said, confidence: 'low' },
      { discoveryId: crypto.randomUUID() },
    );
    review(at, 'admin');
    await see(said);
    expect(screen.getAllByText(said)).toHaveLength(1);
    expect(screen.queryByText(words.review.noEvidence)).toBeNull();
  });
});

describe('the editor', () => {
  test('says on opening that a change already waits, with a link to it', async () => {
    const at = await world();
    const { id } = await at.add('กำไร');
    at.as('analyst');
    await call(
      knowledgeApi(at.place)({ itemId: id }).versions.post({
        ...empty,
        title: 'กำไร',
        body: 'ของนักวิเคราะห์',
        save: 'submit',
        read: await readNow(at.place, id),
      }),
    );
    at.as('admin');
    show(<KnowledgeEdit place={at.place} itemId={id} access={at.access.admin} nav={nav().value} />);
    await see(fill(words.pendingNotice, { name: 'Ann Analyst' }));
    expect(screen.getByRole('link', { name: words.pendingOpen }).getAttribute('href')).toBe(
      `/review/${id}`,
    );
  });

  test('can be cancelled', async () => {
    const at = await world();
    const { id } = await at.add('กำไร');
    const to = nav();
    at.as('admin');
    show(<KnowledgeEdit place={at.place} itemId={id} access={at.access.admin} nav={to.value} />);
    await press(en.app.cancel);
    expect(to.went[0]).toMatchObject({ screen: 'item', itemId: id });
  });

  test('folds SQL and tables unless they are filled or the type needs them', async () => {
    const at = await world();
    create(at, 'admin');
    await found(words.saveApprove);
    await screen.findByRole('option', { name: WS_SHOP() });
    choose(words.where, WS_SHOP());
    choose(words.type, words.types.metric);
    await screen.findByText(words.tables);
    expect(fold(words.more).open).toBe(false);
    expect(fold(words.more).contains(screen.getByLabelText(words.sql))).toBe(true);
    choose(words.type, words.types.query);
    expect(screen.getByLabelText(words.sql).closest('details')).toBeNull();
    choose(words.type, words.types.table);
    expect((await screen.findByText(words.tables)).closest('details')).toBeNull();
    choose(words.type, words.types.relationship);
    expect(screen.queryByText(words.tables)).toBeNull();
  });
});

describe('the small things', () => {
  test('the item page puts the waiting change on top and folds the versions', async () => {
    const at = await world();
    const { id } = await at.add('กำไร', { body: 'ราคาลบต้นทุน' });
    at.as('analyst');
    await call(
      knowledgeApi(at.place)({ itemId: id }).versions.post({
        ...empty,
        title: 'กำไร',
        body: 'ใหม่',
        save: 'submit',
        read: await readNow(at.place, id),
      }),
    );
    item(at, 'admin', id);
    const banner = await see(words.changeWaiting);
    const meaning = screen.getByText('ราคาลบต้นทุน', { selector: 'p.text-lg' });
    expect(banner.compareDocumentPosition(meaning) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(fold(words.history.title).open).toBe(false);
  });

  test('the back link stands above the title', async () => {
    const at = await world();
    const { id } = await at.add('กำไร');
    item(at, 'viewer', id);
    const back = await screen.findByRole('link', { name: words.back });
    const title = await screen.findByRole('heading', { level: 1 });
    expect(back.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('the list shows the first line of each meaning', async () => {
    const at = await world();
    await at.add('กำไร', { body: 'ราคาลบต้นทุน\nรายละเอียดบรรทัดที่สอง' });
    list(at, 'viewer');
    await see('ราคาลบต้นทุน');
    expect(screen.queryByText('รายละเอียดบรรทัดที่สอง', { exact: false })).toBeNull();
  });

  test('an item that needs review names the missing column', async () => {
    const at = await world();
    const { id } = await at.add('ยอดรวม', {
      dataSourceId: at.source.id,
      references: [{ schema: 'shop', table: 'orders', column: 'total' }],
    });
    await at.snapshot(['id']);
    item(at, 'admin', id);
    await see(fill(words.notUsed.column_removed, { column: 'shop.orders.total' }));
  });

  test('restore is not red', async () => {
    const at = await world();
    const { id } = await at.add('กำไร');
    at.as('admin');
    await call(
      knowledgeApi(at.place)({ itemId: id }).versions.post({
        ...empty,
        title: 'กำไร',
        body: 'ใหม่',
        save: 'approve',
        read: await readNow(at.place, id),
      }),
    );
    item(at, 'admin', id);
    const restore = await found(fill(words.history.restoreNamed, { number: '1' }));
    expect(restore.className).not.toContain('destructive');
    fireEvent.click(restore);
    expect(button(words.history.restoreConfirm).className).not.toContain('destructive');
  });

  test('Thai says definition with one word', async () => {
    const { th } = await import('../i18n/th');
    const { MESSAGES } = await import('../features/answer/messages');
    const all = JSON.stringify([th, MESSAGES.th]);
    expect(all.match(/(?<!คำ)นิยาม|คำจำกัดความ/g)).toBeNull();
  });
});

describe('feedback beside the queue', () => {
  async function asked(at: World) {
    const made = await at.add('ยอดขายสุทธิ');
    const actor = await loadActor(api.database.db, at.analystId, at.place.organizationId);
    const { run } = await startConversation(
      { db: api.database.db, enqueue: async () => {} },
      actor,
      at.place.workspaceId ?? '',
      'เดือนนี้ขายได้เท่าไร',
    );
    await api.database.db
      .update(agentRuns)
      .set({ status: 'completed', answer: 'x', knowledgeVersionIds: [made.versionId] })
      .where(eq(agentRuns.id, run.id));
    await saveAnswerFeedback(api.database.db, actor, at.place.workspaceId ?? '', run.id, {
      verdict: 'wrong',
      reason: 'definition',
    });
    return made;
  }

  test('offers to correct each definition used, before writing a new one', async () => {
    const at = await world();
    await asked(at);
    review(at, 'admin');
    const correct = await screen.findByRole('link', {
      name: fill(words.feedback.correct, { name: 'ยอดขายสุทธิ' }),
    });
    const write = screen.getByRole('link', { name: words.feedback.write });
    expect(correct.compareDocumentPosition(write) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('“Done” moves it under “Closed”, with who and when', async () => {
    const at = await world();
    await asked(at);
    review(at, 'admin');
    await press(words.feedback.done);
    const closed = await screen.findByText(fill(words.feedback.closed, { count: '1' }));
    expect(closed.closest('details')?.textContent).toContain('Wan Admin');
    expect(screen.queryByRole('button', { name: words.feedback.done })).toBeNull();
  });
});

describe('knowledge that is not used until someone checks it', () => {
  const k = words.check;
  const moved = (at: World) =>
    api.database.db
      .update(dataSources)
      .set({ repointedAt: sql`clock_timestamp()` })
      .where(eq(dataSources.id, at.source.id));
  const changed = words.notUsed.database_changed;
  const gone = fill(words.notUsed.column_removed, { column: 'shop.orders.total' });
  const total = (at: World) => ({
    references: [{ dataSourceId: at.source.id, schema: 'shop', table: 'orders', column: 'total' }],
  });

  test('says why on the list, for both reasons', async () => {
    const at = await world();
    await at.add('Old host', { dataSourceId: at.source.id });
    await moved(at);
    await at.add('Order total', total(at));
    await at.snapshot(['id']);
    list(at, 'viewer');
    await see(changed);
    await see(gone);
  });

  test('is used again once an approver says it is still right, on its own page', async () => {
    const at = await world();
    const { id } = await at.add('Order total', total(at));
    await at.snapshot(['id']);
    item(at, 'analyst', id);
    await see(gone);
    absent(k.stillRight);
    await see(words.review.waits);
    cleanup();
    item(at, 'admin', id);
    await press(k.stillRight);
    await see(fill(k.consequence, { name: 'Order total' }));
    await press(k.confirm);
    // Compared as a boolean: printing an element on each failed look takes seconds.
    await waitFor(() => expect(screen.queryByText(gone) === null).toBe(true), { timeout: 5000 });
    absent(k.stillRight);
  }, 20_000);

  test('is counted for its data source, and checked all at once by an approver', async () => {
    const at = await world();
    await at.add('One', { dataSourceId: at.source.id });
    await at.add('Two', { dataSourceId: at.source.id });
    await moved(at);
    const waiting = fill(k.waitingMany, { count: '2', source: 'Shop' });
    const notice = (who: 'admin' | 'analyst') => {
      at.as(who);
      show(
        <SourceCheck
          place={{ ...at.place, workspaceId: at.place.workspaceId as string }}
          dataSourceId={at.source.id}
          access={at.access[who]}
          nav={nav().value}
        />,
      );
    };
    notice('analyst');
    await see(waiting);
    expect(screen.getByRole('link', { name: k.see })).toBeDefined();
    absent(fill(k.all, { count: '2' }));
    cleanup();
    notice('admin');
    await press(fill(k.all, { count: '2' }));
    await see(fill(k.allConsequence, { count: '2', source: 'Shop' }));
    await press(k.allConfirm);
    await see(fill(k.done, { count: '2' }));
    expect(screen.queryByText(waiting)).toBeNull();
  });

  test('the list offers the same for each data source, and shows only what waits when asked', async () => {
    const at = await world();
    await at.add('One', { dataSourceId: at.source.id });
    await moved(at);
    await at.add('Unaffected');
    at.as('admin');
    show(
      <KnowledgeList
        place={at.place}
        access={at.access.admin}
        nav={nav().value}
        check={at.source.id}
      />,
    );
    await see(fill(k.waitingOne, { source: 'Shop' }));
    expect(screen.queryByText('Unaffected')).toBeNull();
    expect(screen.getByRole('button', { name: fill(k.all, { count: '1' }) })).toBeDefined();
  });
});

describe('a proposal edited while it moved', () => {
  test('keeps what was typed, shows what is there, and can be sent again', async () => {
    const at = await world();
    const { id } = await at.add('Margin', { body: 'First words.' });
    const propose = async (body: string) => {
      at.as('analyst');
      await call(
        knowledgeApi(at.place)({ itemId: id }).versions.post({
          ...empty,
          title: 'Margin',
          body,
          save: 'submit',
          read: await readNow(at.place, id),
        }),
      );
      at.as('admin');
    };
    await propose('Analyst wording.');
    review(at, 'admin');
    await press(words.review.editFirst);
    type(words.body, 'Reviewer wording.');
    await propose('Second thoughts.');
    await press(words.approveWithEdit);
    await see(words.moved.help);
    expect(document.body.textContent).toContain('Second');
    expect((screen.getByLabelText(words.body) as HTMLTextAreaElement).value).toBe(
      'Reviewer wording.',
    );
    await press(words.approveWithEdit);
    await waitFor(async () => {
      const [first] = (await getItem(at.place, id)).versions;
      expect([first?.status, first?.body]).toEqual(['approved', 'Reviewer wording.']);
    });
  });
});

describe('“change that one” and a draft of it', () => {
  async function drafted(who: 'admin' | 'analyst') {
    const at = await world();
    const { id } = await at.add('Margin', { body: 'First words.', dataSourceId: at.source.id });
    at.as(who);
    await call(
      knowledgeApi(at.place)({ itemId: id }).versions.post({
        ...empty,
        title: 'Margin',
        body: 'Unfinished words.',
        references: [{ schema: 'shop', table: 'orders' }],
        save: 'draft',
        read: await readNow(at.place, id),
      }),
    );
    create(at, 'admin');
    await found(words.saveApprove);
    await see(WS_SHOP());
    choose(words.where, WS_SHOP());
    type(words.name, 'Margin');
    type(words.body, 'Third words.');
    await press(words.saveApprove);
    return { at, id };
  }

  test('starts from the person’s own draft, and says so', async () => {
    const { at, id } = await drafted('admin');
    await see(words.draft.own);
    await see(words.conflict.myDraft);
    await see('Unfinished');
    await press(words.conflict.useExisting);
    await waitFor(async () => {
      const [first] = (await getItem(at.place, id)).versions;
      expect([first?.body, first?.references.length]).toEqual(['Third words.', 1]);
    });
  });

  test('names whose draft is there before anything is replaced', async () => {
    const { at, id } = await drafted('analyst');
    await see(fill(words.draft.theirs, { name: 'Ann Analyst' }));
    await press(words.conflict.useExisting);
    await waitFor(async () => {
      const { versions } = await getItem(at.place, id);
      expect(versions.map((each) => [each.status, each.body])).toEqual([
        ['approved', 'Third words.'],
        ['superseded', 'Unfinished words.'],
        ['superseded', 'First words.'],
      ]);
    });
  });
});

describe('“Still right” and what it leaves', () => {
  const k = words.check;
  const moved = (at: World) =>
    api.database.db
      .update(dataSources)
      .set({ repointedAt: sql`clock_timestamp()` })
      .where(eq(dataSources.id, at.source.id));
  const notice = (at: World) => {
    at.as('admin');
    show(
      <SourceCheck
        place={{ ...at.place, workspaceId: at.place.workspaceId as string }}
        dataSourceId={at.source.id}
        access={at.access.admin}
        nav={nav().value}
      />,
    );
  };

  test('names what all at once leaves, and why', async () => {
    const at = await world();
    await at.add('One', { dataSourceId: at.source.id });
    await at.add('Order total', {
      references: [
        { dataSourceId: at.source.id, schema: 'shop', table: 'orders', column: 'total' },
      ],
    });
    await at.snapshot(['id']);
    await moved(at);
    notice(at);
    const left = fill(k.left, { name: 'Order total', why: k.why.column });
    await see(left);
    await press(fill(k.all, { count: '1' }));
    await press(k.allConfirm);
    await see(fill(k.done, { count: '1' }));
    await see(left);
  });

  test('is refused for a data source that moved since the page was read', async () => {
    const at = await world();
    const { id } = await at.add('One', { dataSourceId: at.source.id });
    await moved(at);
    item(at, 'admin', id);
    await press(k.stillRight);
    await moved(at);
    await press(k.confirm);
    await see(en.errors.KNOWLEDGE_MOVED);
    cleanup();
    notice(at);
    await press(fill(k.all, { count: '1' }));
    await moved(at);
    await press(k.allConfirm);
    await see(en.errors.KNOWLEDGE_MOVED);
    // Read again, it can be said.
    await press(fill(k.all, { count: '1' }));
    await press(k.allConfirm);
    await see(fill(k.done, { count: '1' }));
  }, 20_000);
});
