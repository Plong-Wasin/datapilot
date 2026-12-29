// Discovery and conflicts against the real API, one state and permission at a time.
import './dom';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { createOrganization, createWorkspace, loadActor, setModelChoice } from '@datapilot/core';
import {
  allowedTables,
  knowledgeDiscoveries,
  organizationMembers,
  schemaSnapshots,
  workspaceMembers,
} from '@datapilot/db';
import { createDataSource } from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import type { ReactNode } from 'react';
import { knowledgeAccess, knowledgeApi, type Place } from '../features/knowledge/api';
import { Discovery } from '../features/knowledge/discovery';
import { KnowledgeItem } from '../features/knowledge/item';
import { KnowledgeList } from '../features/knowledge/list';
import type { Nav } from '../features/knowledge/nav';
import { fill, I18nProvider, type Language } from '../i18n';
import { en } from '../i18n/en';
import { call } from '../lib/api';
import { startApi } from './api';
import { cleanup, fireEvent, render, screen, waitFor } from './dom';

const words = en.knowledge;
const d = words.discovery;
const c = words.disagreements;
const platform = { ollama: { baseUrl: 'http://127.0.0.1:9' } };

let api: Awaited<ReturnType<typeof startApi>>;
beforeAll(async () => {
  api = await startApi({ platform });
}, 60_000);
afterEach(cleanup);
afterAll(async () => {
  await api?.stop();
}, 60_000);

const show = (node: ReactNode, language: Language = 'en') =>
  render(<I18nProvider initial={language}>{node}</I18nProvider>);
const see = (text: string) =>
  screen.findAllByText(text, { exact: false }, { timeout: 5000 }).then((all) => all[0]);
const press = async (name: string) =>
  fireEvent.click(
    (await screen.findAllByRole('button', { name }, { timeout: 5000 }))[0] as Element,
  );
const absent = (name: string) => expect(screen.queryByRole('button', { name })).toBeNull();
const noLink = (name: string) => expect(screen.queryByRole('link', { name })).toBeNull();

const nav: Nav = {
  link: (to, children) => <a href={`/${to.screen}/${to.itemId ?? ''}`}>{children}</a>,
  go: () => {},
};

async function world() {
  const db = api.database.db;
  const owner = await api.signIn('Olivia Owner');
  const { id: organizationId } = await createOrganization(db, owner.userId, { name: 'Acme' });
  const actor = await loadActor(db, owner.userId, organizationId);
  const { id: workspaceId } = await createWorkspace(db, actor, { name: 'Sales' });
  async function join(name: string, role: 'admin' | 'analyst' | 'viewer') {
    const account = await api.signIn(name);
    const [member] = await db
      .insert(organizationMembers)
      .values({ organizationId, userId: account.userId, role: 'member' })
      .returning();
    if (!member) throw new Error('no member');
    await db
      .insert(workspaceMembers)
      .values({ organizationId, workspaceId, memberId: member.id, role });
    return account;
  }
  const people = {
    owner,
    admin: await join('Wan Admin', 'admin'),
    analyst: await join('Ann Analyst', 'analyst'),
    viewer: await join('Vic Viewer', 'viewer'),
  };
  const place: Place = { organizationId, workspaceId };
  const source = await createDataSource(db, { organizationId, workspaceId, name: 'Shop' });
  const columns = { organizationId, workspaceId, dataSourceId: source.id };
  const column = (name: string) => ({ name, dataType: 'int', nullable: true, comment: null });
  await db.insert(schemaSnapshots).values({
    ...columns,
    objects: [
      {
        schema: 'shop',
        name: 'orders',
        kind: 'table',
        comment: null,
        rowEstimate: null,
        columns: ['id', 'total'].map(column),
        primaryKey: ['id'],
        foreignKeys: [],
      },
    ],
    difference: {},
    createdAt: new Date(),
  });
  const allow = () =>
    db.insert(allowedTables).values({ ...columns, schema: 'shop', name: 'orders', kind: 'table' });
  await allow();

  const access = {
    admin: knowledgeAccess('member', 'admin', true),
    analyst: knowledgeAccess('member', 'analyst', true),
    viewer: knowledgeAccess('member', 'viewer', true),
  };
  const as = (who: keyof typeof people) => api.as(people[who]);

  return {
    place,
    source,
    access,
    as,
    closeTables: () => db.delete(allowedTables).where(eq(allowedTables.dataSourceId, source.id)),
    async chooseModel() {
      await setModelChoice(
        { db, platform } as unknown as Parameters<typeof setModelChoice>[0],
        actor,
        {},
        [{ connection: { platform: 'ollama' }, model: 'scripted' }],
      );
    },
    /** A discovery as the worker would have left it. */
    async discovery(
      values: Partial<typeof knowledgeDiscoveries.$inferInsert>,
      by: keyof typeof people = 'analyst',
    ) {
      await db.insert(knowledgeDiscoveries).values({
        ...columns,
        requestedByUserId: people[by].userId,
        ...values,
      });
    },
    async metric(title: string, sql: string) {
      as('admin');
      return call(
        knowledgeApi(place).post({
          type: 'metric',
          title,
          body: 'What it means.',
          dataSourceId: source.id,
          details: { sql },
          references: [],
          evidence: {},
          save: 'approve',
        }),
      );
    },
  };
}

type World = Awaited<ReturnType<typeof world>>;
const counts = { tables: 1, modelCalls: 1, proposed: 0, known: 0, dropped: 0 };

const discovery = (at: World, who: keyof World['access'], language: Language = 'en') => {
  at.as(who);
  show(<Discovery place={at.place} access={at.access[who]} nav={nav} />, language);
};

describe('discovery', () => {
  test('nothing allowed yet: who allows tables, and no way to start', async () => {
    const at = await world();
    await at.closeTables();
    discovery(at, 'analyst');
    await see(d.nothingAllowed);
    await see(d.askAdmin);
    absent(d.start);
    noLink(d.allowTables);
    cleanup();
    discovery(at, 'admin');
    await see(d.nothingAllowed);
    screen.getByRole('link', { name: d.allowTables });
  });

  test('no model chosen: says only names are used, and leads to the models', async () => {
    const at = await world();
    discovery(at, 'admin');
    await see(d.noModel);
    screen.getByRole('link', { name: d.chooseModel });
    await see(d.start);
  });

  test('before it starts: the source, the counts, and what goes to the model', async () => {
    const at = await world();
    await at.chooseModel();
    discovery(at, 'analyst');
    await see(fill(d.scope, { name: 'Shop', tables: '1', calls: '1' }));
    await see(d.sent);
  });

  test('starting sends the language, then shows progress, and cancel stops it', async () => {
    const at = await world();
    discovery(at, 'analyst', 'th');
    const { th } = await import('../i18n/th');
    const t = th.knowledge.discovery;
    await press(t.start);
    await see(t.queued);
    expect(screen.queryByText(t.progress.split('{')[0] ?? '', { exact: false })).toBeNull();
    at.as('analyst');
    const [row] = await api.database.db
      .select()
      .from(knowledgeDiscoveries)
      .where(eq(knowledgeDiscoveries.dataSourceId, at.source.id));
    expect(row?.progress).toEqual({ language: 'th' });
    await press(t.cancel);
    await see(t.cancelled);
    await see(t.start);
    absent(t.cancel);
  });

  test('running: the counts so far', async () => {
    const at = await world();
    await at.discovery({
      status: 'running',
      heartbeatAt: new Date(),
      progress: { ...counts, proposed: 3 },
    });
    discovery(at, 'analyst');
    await see(d.running);
    await see(fill(d.progress, { tables: '1', calls: '1', proposed: '3' }));
    expect(screen.queryByText(d.startedBy.split('{')[0] ?? '', { exact: false })).toBeNull();
  });

  test('already running, started by someone else: says by whom', async () => {
    const at = await world();
    await at.discovery({ status: 'running', heartbeatAt: new Date(), progress: counts });
    discovery(at, 'admin');
    await see(fill(d.startedBy, { name: 'Ann Analyst' }));
    absent(d.start);
  });

  test('failed: the reason in the reader’s words', async () => {
    const at = await world();
    await at.discovery({
      status: 'failed',
      progress: counts,
      errorCode: 'access_lost',
      errorMessage: 'x',
      finishedAt: new Date(),
    });
    discovery(at, 'analyst');
    await see(d.failed);
    await see(d.reasons.access_lost);
    await see(d.start);
  });

  test('stopped at a limit: which one, with what was proposed', async () => {
    const at = await world();
    await at.discovery({
      status: 'succeeded',
      progress: { ...counts, proposed: 2, stoppedBy: 'tokens' },
      finishedAt: new Date(),
    });
    discovery(at, 'analyst');
    await see(d.limits.tokens);
    await see(fill(d.proposed, { count: '2' }));
  });

  test('nothing new found: says what was already known', async () => {
    const at = await world();
    await at.discovery({
      status: 'succeeded',
      progress: { ...counts, known: 4 },
      finishedAt: new Date(),
    });
    discovery(at, 'analyst');
    await see(d.nothingNew);
    await see(fill(d.known, { count: '4' }));
    noLink(d.review);
  });

  test('finished: how many proposals, with a way to the review queue', async () => {
    const at = await world();
    await at.discovery({
      status: 'succeeded',
      progress: { ...counts, proposed: 2 },
      finishedAt: new Date(),
    });
    discovery(at, 'analyst');
    await see(fill(d.proposed, { count: '2' }));
    expect(screen.getByRole('link', { name: d.review }).getAttribute('href')).toBe('/review/');
  });

  test('a viewer: no permission, and the list offers no search', async () => {
    const at = await world();
    discovery(at, 'viewer');
    await see(en.errors.noPermissionTitle);
    absent(d.start);
  });
});

const SALES = 'select sum(total) from shop.orders';
const NET = 'select sum(total) - 1 from shop.orders';

describe('before a search', () => {
  test('says which tables are looked at, not how often the model is called', async () => {
    const at = await world();
    await at.chooseModel();
    discovery(at, 'analyst');
    await see(fill(d.scope, { name: 'Shop', tables: '1' }));
    expect(d.scope).not.toContain('{calls}');
    expect(d.progress).not.toContain('{calls}');
    expect((await see(d.sent))?.closest('[data-note]')).not.toBeNull();
  });
});

describe('conflicts', () => {
  const list = (at: World, who: keyof World['access']) => {
    at.as(who);
    show(<KnowledgeList place={at.place} access={at.access[who]} nav={nav} />);
  };

  test('shown with both items and what differs, settled by deprecating one, then gone', async () => {
    const at = await world();
    await at.metric('Net sales', SALES);
    await at.metric('net-SALES.', NET);
    list(at, 'admin');
    await see(c.reasons.metric_sql);
    const summary = await see(c.one);
    expect(summary?.closest('details')?.open).toBe(false);
    await see(SALES);
    await see(NET);
    // Each entry of the conflict is a box of its own, with its own actions.
    const boxes = [...document.querySelectorAll('[data-entry]')];
    expect(boxes.map((each) => each.querySelectorAll('button').length)).toEqual([1, 1]);
    screen.getByRole('link', { name: fill(c.change, { name: 'Net sales' }) });
    await press(fill(c.deprecateNamed, { name: 'net-SALES.' }));
    await press(words.deprecateConfirm);
    await waitFor(() => expect(screen.queryByText(c.one) === null).toBe(true), { timeout: 5000 });
  });

  test('a viewer sees them without actions', async () => {
    const at = await world();
    await at.metric('Net sales', SALES);
    await at.metric('net-SALES.', NET);
    list(at, 'viewer');
    await see(c.reasons.metric_sql);
    noLink(fill(c.change, { name: 'Net sales' }));
    absent(fill(c.deprecateNamed, { name: 'Net sales' }));
  });

  test('an item page says it is in conflict', async () => {
    const at = await world();
    const one = await at.metric('Net sales', SALES);
    await at.metric('net-SALES.', NET);
    at.as('viewer');
    show(<KnowledgeItem place={at.place} itemId={one.id} access={at.access.viewer} nav={nav} />);
    await see(c.reasons.metric_sql);
    screen.getByRole('link', { name: 'net-SALES.' });
  });

  test('an overridden item: the list and both item pages say which one is used', async () => {
    const at = await world();
    const organization: Place = { organizationId: at.place.organizationId };
    const term = { type: 'term', title: 'Basket', details: {}, references: [], evidence: {} };
    at.as('owner');
    const wide = await call(
      knowledgeApi(organization).post({ ...term, body: 'Everywhere.', save: 'approve' } as never),
    );
    at.as('admin');
    const near = await call(
      knowledgeApi(at.place).post({ ...term, body: 'Here.', save: 'approve' } as never),
    );
    const said = fill(c.overrides, { item: 'Basket', other: 'Basket' });
    // An override is normal: the row says it, and nothing stands above the list.
    list(at, 'viewer');
    await see(words.overridden);
    expect(screen.queryByText(c.title)).toBeNull();
    cleanup();
    show(<KnowledgeItem place={at.place} itemId={near.id} access={at.access.viewer} nav={nav} />);
    await see(said);
    cleanup();
    at.as('admin');
    show(
      <KnowledgeItem
        place={organization}
        within={at.place.workspaceId}
        itemId={wide.id}
        access={at.access.admin}
        nav={nav}
      />,
    );
    await see(said);
  });
});
