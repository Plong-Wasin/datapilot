// The report screens against the real API and a throwaway customer database.
import '../../test/dom';
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from 'bun:test';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import {
  createDataSource,
  createKnowledge,
  createOrganization,
  createWorkspace,
  deleteDataSource,
  executeQuery,
  loadActor,
  requestSync,
  runSync,
  saveReport,
  setAllowedTables,
} from '@datapilot/core';
import {
  agentRuns,
  dataSources,
  organizationMembers,
  queryResults,
  workspaceMembers,
} from '@datapilot/db';
import {
  createAgentRun,
  createConversation,
  createDataSource as createStoredSource,
} from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import type { ReactNode } from 'react';
import { fill, I18nProvider } from '../../i18n';
import { en } from '../../i18n/en';
import { startApi } from '../../test/api';
import { dataDeps } from '../../test/data-deps';
import { cleanup, fireEvent, render, screen, waitFor } from '../../test/dom';
import { MESSAGES } from '../answer/messages';
import { loadResult } from '../conversations/api';
import { SavableAnswer } from './actions';
import { moment } from './dates';
import { ReportList } from './list';
import { ReportView } from './report';

const words = en.reports;
let api: Awaited<ReturnType<typeof startApi>>;
let customer: Awaited<ReturnType<typeof createPostgresFixture>>;

beforeAll(async () => {
  customer = await createPostgresFixture();
  api = await startApi({ allow: ['127.0.0.1/32'] });
}, 60_000);
afterEach(cleanup);
afterAll(async () => {
  await api?.stop();
  await customer?.drop();
}, 60_000);

const show = (node: ReactNode) => render(<I18nProvider initial="en">{node}</I18nProvider>);
const see = (text: string) => screen.findByText(text, { exact: false }, { timeout: 8000 });
const button = (name: string) => screen.queryByRole('button', { name });
const press = async (name: string) =>
  fireEvent.click(await screen.findByRole('button', { name }, { timeout: 8000 }));

/** A workspace with an answered question of its analyst, who is signed in. */
async function answered(said?: string, program?: (resultId: string) => string) {
  const { db } = api.database;
  const data = dataDeps(api.database, { allow: ['127.0.0.1/32'] }).data;
  const owner = await api.signIn('Olan Owner');
  const { id: organizationId } = await createOrganization(db, owner.userId, { name: 'Acme' });
  const ownerActor = await loadActor(db, owner.userId, organizationId);
  const { id: workspaceId } = await createWorkspace(db, ownerActor, { name: 'Sales' });
  const person = async (name: string, role: 'admin' | 'analyst' | 'viewer') => {
    const account = await api.signIn(name);
    const [member] = await db
      .insert(organizationMembers)
      .values({ organizationId, userId: account.userId, role: 'member' })
      .returning();
    await db
      .insert(workspaceMembers)
      .values({ organizationId, workspaceId, memberId: member?.id ?? '', role });
    return account;
  };
  const viewer = await person('Vee Viewer', 'viewer');
  const analyst = await person('Ann Analyst', 'analyst');
  const admin = await person('Ada Admin', 'admin');
  api.as(analyst);
  const reader = await customer.reader();
  const source = await createDataSource(data, ownerActor, workspaceId, {
    name: 'Shop',
    type: 'postgresql',
    host: reader.host,
    port: reader.port,
    database: reader.database,
    user: reader.user,
    password: reader.password,
    tls: 'off',
    modelSharing: 'schema_only',
  });
  let syncId = '';
  const queue = {
    enqueue: async (id: string) => {
      syncId = id;
    },
  };
  await requestSync(data, queue, ownerActor, workspaceId, source.id);
  await runSync(data, syncId, { lastAttempt: true });
  const allow = (names: string[]) =>
    setAllowedTables(
      db,
      ownerActor,
      workspaceId,
      source.id,
      names.map((name) => ({ schema: 'shop', name })),
    );
  await allow(['customers']);
  const actor = await loadActor(db, analyst.userId, organizationId);
  const { resultId } = await executeQuery(
    data,
    actor,
    workspaceId,
    source.id,
    'select id, name from shop.customers order by id',
  );
  const answer = program
    ? program(resultId ?? '')
    : said
      ? `root = Stack([note, rows])\nnote = Text("${said}")\nrows = DataTable("${resultId}")`
      : `root = Stack([rows])\nrows = DataTable("${resultId}")`;
  const conversation = await createConversation(db, {
    organizationId,
    workspaceId,
    authorUserId: analyst.userId,
  });
  const run = await createAgentRun(db, conversation, {
    status: 'completed',
    question: 'Who buys from us?',
    answer,
  });
  const place = { organizationId, workspaceId };
  const save = () => saveReport(db, actor, workspaceId, { runId: run.id, title: 'ลูกค้าของเรา' });
  return { place, run, owner, admin, viewer, analyst, allow, save, resultId: resultId ?? '' };
}

const view = (
  place: Parameters<typeof ReportView>[0]['place'],
  reportId: string,
  onDeleted = () => {},
) => show(<ReportView place={place} reportId={reportId} onDeleted={onDeleted} />);

type Answered = Awaited<ReturnType<typeof answered>>;

/** The answer as the conversation shows it, with what can be done with it. */
const offer = ({ place, run, resultId }: Answered) =>
  show(
    <SavableAnswer
      offer
      place={place}
      runId={run.id}
      question={run.question}
      program={run.answer}
      text=""
      resultIds={[resultId]}
      loadResult={(id) => loadResult(place, id)}
    />,
  );
const rowsInFile = (rows: string) => fill(words.downloadTable, { rows });
const TABLE = rowsInFile(fill(words.rows.other, { count: '2' }));
const downloads = () => screen.queryAllByRole('button', { name: /CSV/ });

test('saving says who will see the rows, and leads to the report', async () => {
  const at = await answered();
  offer(at);
  await press(words.save);
  await see(words.shares);
  const title = screen.getByLabelText(words.name) as HTMLInputElement;
  expect(title.value).toBe('Who buys from us?');
  await press(words.saveConfirm);
  await see(words.saved);
  const link = screen.getByRole('link', { name: words.open });
  expect(link.getAttribute('href')).toStartWith(
    `/o/${at.place.organizationId}/w/${at.place.workspaceId}/reports/`,
  );
  expect(downloads()).toHaveLength(1);
});

test('the downloads are out of the way while the save form is open', async () => {
  offer(await answered());
  await screen.findByRole('button', { name: TABLE }, { timeout: 8000 });
  await press(words.save);
  expect(downloads()).toHaveLength(0);
  await press(en.app.cancel);
  expect(downloads()).toHaveLength(1);
});

test('an export that is refused says why instead of saving a file', async () => {
  const at = await answered();
  const clicked = spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  offer(at);
  await press(TABLE);
  await waitFor(() => expect(clicked).toHaveBeenCalledTimes(1));
  await at.allow([]);
  await press(TABLE);
  await see(words.downloadRefused.result);
  expect(clicked).toHaveBeenCalledTimes(1);
  clicked.mockRestore();
});

test('a download says how many rows the file holds, and when they are only the first', async () => {
  const at = await answered();
  offer(at);
  await screen.findByRole('button', { name: TABLE }, { timeout: 8000 });
  cleanup();
  await api.database.db
    .update(queryResults)
    .set({ truncated: true })
    .where(eq(queryResults.id, at.resultId));
  offer(at);
  const cut = fill(words.downloadCut, { rows: fill(words.rows.other, { count: '2' }) });
  await screen.findByRole('button', { name: cut }, { timeout: 8000 });
  expect(downloads()).toHaveLength(1);
});

test('a chart carries its own download under it, once, though a table repeats its rows', async () => {
  offer(
    await answered(undefined, (id) =>
      [
        'root = Stack([bar, rows])',
        `bar = Chart("bar", "${id}", "name", ["id"], "Buyers")`,
        `rows = DataTable("${id}")`,
      ].join('\n'),
    ),
  );
  const name = fill(words.downloadChart, { rows: fill(words.rows.other, { count: '2' }) });
  const found = await screen.findByRole('button', { name }, { timeout: 8000 });
  const chart = screen.getByRole('figure');
  expect(chart.compareDocumentPosition(found) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(downloads()).toHaveLength(1);
});

test('a result shown only as a single number can still be downloaded', async () => {
  offer(
    await answered(
      undefined,
      (id) => `root = Stack([m])\nm = MetricCard("Buyer", "${id}", "id", 0)`,
    ),
  );
  const name = fill(words.downloadData, { rows: fill(words.rows.other, { count: '2' }) });
  await screen.findByRole('button', { name }, { timeout: 8000 });
});

test('a report saved from an answer of three days ago says the data is three days old; after a refresh it says now', async () => {
  const at = await answered();
  const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  await api.database.db
    .update(queryResults)
    .set({ createdAt: threeDaysAgo })
    .where(eq(queryResults.id, at.resultId));
  const { id } = await at.save();
  const asOf = (when: Date) =>
    fill(words.dataAsOf, { date: moment(when.toISOString(), 'en', 'UTC') });
  view(at.place, id);
  await see(asOf(threeDaysAgo));
  cleanup();
  show(<ReportList place={at.place} canAsk />);
  await see(asOf(threeDaysAgo));
  cleanup();
  view(at.place, id);
  await press(words.refresh);
  // Not the node itself: printing one on each miss takes longer than the refresh.
  await waitFor(() => expect(screen.queryByText(asOf(threeDaysAgo)) === null).toBe(true), {
    timeout: 8000,
  });
  // The minute may turn between the refresh and this line.
  const now = new Set([new Date(), new Date(Date.now() - 60_000)].map(asOf));
  expect([...now].flatMap((line) => screen.queryAllByText(line))).toHaveLength(1);
}, 30_000);

test('a report shows the definition its answer cites, or says it is not there for the reader', async () => {
  const at = await answered();
  const { db } = api.database;
  const { organizationId, workspaceId } = at.place;
  const data = dataDeps(api.database).data;
  const actor = await loadActor(db, at.owner.userId, organizationId);
  const other = await createStoredSource(db, { organizationId, workspaceId });
  const define = (title: string, dataSourceId?: string) =>
    createKnowledge(data, actor, workspaceId, {
      type: 'term',
      title,
      body: 'What it means.',
      dataSourceId,
      save: 'approve',
    });
  const seen = await define('Good customer');
  const unseen = await define('Secret customer', other.id);
  const cards = [seen, unseen].map((each, at) => `k${at} = KnowledgeCard("${each.versionId}")`);
  await db
    .update(agentRuns)
    .set({
      answer: [`root = Stack([k0, k1, rows])`, ...cards, `rows = DataTable("${at.resultId}")`].join(
        '\n',
      ),
    })
    .where(eq(agentRuns.id, at.run.id));
  const { id } = await at.save();
  await db.update(dataSources).set({ deletedAt: new Date() }).where(eq(dataSources.id, other.id));
  api.as(at.viewer);
  view(at.place, id);
  await see('Good customer');
  await see(MESSAGES.en.knowledgeMissing);
  expect(screen.queryByText('Secret customer')).toBeNull();
});

test('a viewer reads the rows and can download them, and can change nothing', async () => {
  const { place, viewer, save } = await answered();
  const { id } = await save();
  api.as(viewer);
  view(place, id);
  await see('Ann');
  await see('Saved by Ann Analyst');
  await see(words.askSaver);
  // A Thai title is marked as Thai in an English interface too, so it is not wrapped as balanced.
  expect(screen.getByRole('heading', { level: 1 }).getAttribute('lang')).toBe('th');
  await screen.findByRole('button', { name: TABLE }, { timeout: 8000 });
  for (const name of [words.refresh, words.rename, words.delete]) expect(button(name)).toBeNull();
  expect(screen.queryByText('select name from', { exact: false })).toBeNull();
});

test('the author refreshes, renames and deletes, and the screen says who refreshed', async () => {
  const { place, save } = await answered();
  const { id } = await save();
  await customer.admin.query("insert into shop.customers values (9, 'Zed')");
  let deleted = false;
  view(place, id, () => {
    deleted = true;
  });
  await see('Ann');
  expect(screen.queryByText('Zed')).toBeNull();
  expect(screen.queryByText(words.askSaver)).toBeNull();
  await press(words.refresh);
  await see('Zed');
  await see('Refreshed by Ann Analyst');
  await press(words.rename);
  // The age of the data stays in sight while the name is typed.
  expect(screen.queryByText(/^Data as of/) === null).toBe(false);
  fireEvent.change(screen.getByLabelText(words.name), { target: { value: 'Buyers' } });
  await press(en.app.save);
  await screen.findByRole('heading', { name: 'Buyers' });
  await press(words.delete);
  await see(fill(words.deleteConsequence, { title: 'Buyers' }));
  await press(words.deleteConfirm);
  await waitFor(() => expect(deleted).toBe(true));
  cleanup();
  show(<ReportList place={place} canAsk />);
  await see(words.empty);
  await customer.admin.query('delete from shop.customers where id = 9');
});

/** The notice about words written before a refresh. */
const OUTDATED = words.outdated;

test('every role is told after a refresh, not before, that the words are older than the rows', async () => {
  const { place, owner, admin, analyst, viewer, save } = await answered('Three buy from us.');
  const { id } = await save();
  const everyone = [owner, admin, analyst, viewer];
  const read = async (check: () => void) => {
    for (const account of everyone) {
      api.as(account);
      view(place, id);
      await see('Three buy from us.');
      check();
      cleanup();
    }
  };
  await read(() => expect(screen.queryByText(OUTDATED, { exact: false })).toBeNull());
  api.as(analyst);
  view(place, id);
  await press(words.refresh);
  await see(OUTDATED);
  cleanup();
  await read(() => expect(screen.queryByText(OUTDATED, { exact: false })).not.toBeNull());
});

test('a refreshed report whose model wrote no text has no notice about it', async () => {
  const { place, save } = await answered();
  const { id } = await save();
  view(place, id);
  await press(words.refresh);
  await see('Refreshed by Ann Analyst');
  expect(screen.queryByText(OUTDATED, { exact: false })).toBeNull();
});

test('a report of a closed table keeps its title and says why its rows are gone', async () => {
  const { place, viewer, save, allow } = await answered();
  const { id } = await save();
  await allow([]);
  api.as(viewer);
  view(place, id);
  await screen.findByRole('heading', { name: 'ลูกค้าของเรา' });
  await see(words.hidden.table_not_allowed);
  expect(screen.queryByText('Ann', { exact: true })).toBeNull();
  expect(downloads()).toHaveLength(0);
  cleanup();
  show(<ReportList place={place} canAsk={false} />);
  await see(words.badge);
});

test('a report whose data source was deleted says so, and whom to ask', async () => {
  const { place, viewer, owner, save } = await answered();
  const { id } = await save();
  const { db } = api.database;
  const actor = await loadActor(db, owner.userId, place.organizationId);
  const [source] = await db
    .select()
    .from(dataSources)
    .where(eq(dataSources.workspaceId, place.workspaceId));
  await deleteDataSource(db, actor, place.workspaceId, source?.id ?? '');
  api.as(viewer);
  view(place, id);
  await see(words.hidden.removedTitle);
  await see(words.hidden.data_source_removed);
});
