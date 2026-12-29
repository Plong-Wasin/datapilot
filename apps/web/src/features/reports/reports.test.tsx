// The report screens against the real API and a throwaway customer database.
import '../../test/dom';
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from 'bun:test';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import {
  createDataSource,
  createOrganization,
  createWorkspace,
  executeQuery,
  loadActor,
  requestSync,
  runSync,
  saveReport,
  setAllowedTables,
} from '@datapilot/core';
import { organizationMembers, workspaceMembers } from '@datapilot/db';
import { createAgentRun, createConversation } from '@datapilot/db/testing';
import type { ReactNode } from 'react';
import { I18nProvider } from '../../i18n';
import { en } from '../../i18n/en';
import { startApi } from '../../test/api';
import { dataDeps } from '../../test/data-deps';
import { cleanup, fireEvent, render, screen, waitFor } from '../../test/dom';
import { AnswerActions } from './actions';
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
async function answered(said?: string) {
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
    'select name from shop.customers order by id',
  );
  const conversation = await createConversation(db, {
    organizationId,
    workspaceId,
    authorUserId: analyst.userId,
  });
  const run = await createAgentRun(db, conversation, {
    status: 'completed',
    question: 'Who buys from us?',
    answer: said
      ? `root = Stack([note, rows])\nnote = Text("${said}")\nrows = DataTable("${resultId}")`
      : `root = Stack([rows])\nrows = DataTable("${resultId}")`,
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

test('saving says who will see the rows, and leads to the report', async () => {
  const { place, run, resultId } = await answered();
  show(
    <AnswerActions place={place} runId={run.id} question={run.question} resultIds={[resultId]} />,
  );
  await press(words.save);
  await see(words.shares);
  const title = screen.getByLabelText(words.name) as HTMLInputElement;
  expect(title.value).toBe('Who buys from us?');
  await press(words.saveConfirm);
  await see(words.saved);
  const link = screen.getByRole('link', { name: words.open });
  expect(link.getAttribute('href')).toStartWith(
    `/o/${place.organizationId}/w/${place.workspaceId}/reports/`,
  );
});

test('an export that is refused says why instead of saving a file', async () => {
  const { place, run, resultId, allow } = await answered();
  const clicked = spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  show(
    <AnswerActions place={place} runId={run.id} question={run.question} resultIds={[resultId]} />,
  );
  await press(words.download);
  await waitFor(() => expect(clicked).toHaveBeenCalledTimes(1));
  await allow([]);
  await press(words.download);
  await see(en.errors.NOT_FOUND);
  expect(clicked).toHaveBeenCalledTimes(1);
  clicked.mockRestore();
});

test('a viewer reads the rows and can download them, and can change nothing', async () => {
  const { place, viewer, save } = await answered();
  const { id } = await save();
  api.as(viewer);
  view(place, id);
  await see('Ann');
  await see('Saved by Ann Analyst');
  expect(button(words.download)).not.toBeNull();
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
  await press(words.refresh);
  await see('Zed');
  await see('Refreshed by Ann Analyst');
  await press(words.rename);
  fireEvent.change(screen.getByLabelText(words.name), { target: { value: 'Buyers' } });
  await press(en.app.save);
  await screen.findByRole('heading', { name: 'Buyers' });
  await press(words.delete);
  await see(words.deleteConsequence);
  await press(words.deleteConfirm);
  await waitFor(() => expect(deleted).toBe(true));
  cleanup();
  show(<ReportList place={place} canAsk />);
  await see(words.empty);
  await customer.admin.query('delete from shop.customers where id = 9');
});

/** The notice about words written before a refresh, without the date it names. */
const OUTDATED = words.outdated.split('{date}')[0] ?? '';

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
  expect(button(words.download)).toBeNull();
  cleanup();
  show(<ReportList place={place} canAsk={false} />);
  await see(words.badge);
});
