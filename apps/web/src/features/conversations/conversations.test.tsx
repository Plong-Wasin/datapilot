// The conversation screens against the real API, a throwaway customer database and the analyst
// agent on a scripted model. No model provider is called.
import '../../test/dom';
import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { createFakeAdapter, type FakeTurn } from '@datapilot/ai/testing';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import {
  createAnalyst,
  createDataSource,
  createLogger,
  createOrganization,
  createWorkspace,
  DEFAULT_RUN_LIMITS,
  endRun,
  executeRun,
  loadActor,
  requestSync,
  runSync,
  setAllowedTables,
  startConversation,
} from '@datapilot/core';
import {
  dataSources,
  modelChoices,
  organizationMembers,
  providerConnections,
  queryResults,
  workspaceMembers,
} from '@datapilot/db';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router';
import { eq } from 'drizzle-orm';
import { type ReactNode, useRef } from 'react';
import { OrganizationContext } from '../../components/shell/organization-context';
import { I18nProvider } from '../../i18n';
import { en } from '../../i18n/en';
import { th } from '../../i18n/th';
import { startApi } from '../../test/api';
import { dataDeps } from '../../test/data-deps';
import { cleanup, fireEvent, render, screen, waitFor } from '../../test/dom';
import { MESSAGES } from '../answer/messages';
import { askQuestion } from './api';
import { ExampleQuestions } from './example-questions';
import { Failure } from './run-view';
import { ConversationsLayout, NewConversation } from './screens';
import { Start } from './start';
import { Thread } from './thread';
import { useFollowBottom } from './use-follow-bottom';

const words = en.conversations;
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
const data = () => dataDeps(api.database, { allow: ['127.0.0.1/32'] }).data;

async function workspace(options: { model?: boolean; tables?: string[] | null } = {}) {
  const { db } = api.database;
  const owner = await api.signIn('Olan Owner');
  const { id: organizationId } = await createOrganization(db, owner.userId, { name: 'Acme' });
  const actor = await loadActor(db, owner.userId, organizationId);
  const { id: workspaceId } = await createWorkspace(db, actor, { name: 'Sales' });
  const place = { organizationId, workspaceId };
  if (options.model !== false) {
    // A connection that nothing ever calls: the agent runs on the scripted model.
    const [connection] = await db
      .insert(providerConnections)
      .values({ organizationId, name: 'Local', provider: 'ollama', baseUrl: 'http://127.0.0.1:9' })
      .returning();
    await db.insert(modelChoices).values({
      organizationId,
      position: 0,
      connectionId: connection?.id,
      model: 'scripted',
    });
  }
  if (options.tables !== null) {
    const reader = await customer.reader();
    const source = await createDataSource(data(), actor, workspaceId, {
      name: 'Shop',
      type: 'postgresql',
      host: reader.host,
      port: reader.port,
      database: reader.database,
      user: reader.user,
      password: reader.password,
      tls: 'off',
      modelSharing: 'schema_and_results',
    });
    let syncId = '';
    await requestSync(
      data(),
      {
        enqueue: async (id) => {
          syncId = id;
        },
      },
      actor,
      workspaceId,
      source.id,
    );
    await runSync(data(), syncId, { lastAttempt: true });
    await setAllowedTables(
      db,
      actor,
      workspaceId,
      source.id,
      (options.tables ?? ['customers', 'orders']).map((name) => ({ schema: 'shop', name })),
    );
  }
  return { place, owner, actor };
}

/** The result id the model was last told, in the run being worked. */
let lastResult = () => 'none';

/** Runs a queued run as the worker would, on these scripted turns. */
async function work(
  runId: string,
  turns: FakeTurn[],
  other?: ReturnType<typeof createFakeAdapter>['adapter'],
) {
  const model = createFakeAdapter(turns);
  lastResult = () =>
    (model.calls.at(-1)?.messages ?? [])
      .map((message) => /"resultId":"([^"]+)"/.exec(String(message.content))?.[1])
      .findLast(Boolean) ?? 'none';
  await executeRun(
    {
      db: api.database.db,
      announcer: { publish: async () => {}, subscribe: async () => () => {}, close: () => {} },
      logger: createLogger({ write: () => {} }),
      models: async () => ({
        adapter: other ?? model.adapter,
        used: () => ({ provider: 'anthropic', model: 'fake-model' }),
      }),
      limits: DEFAULT_RUN_LIMITS,
      ...createAnalyst(data()),
    },
    runId,
  );
}

const asks = (actor: Awaited<ReturnType<typeof workspace>>, question: string) =>
  startConversation(
    { db: api.database.db, enqueue: async () => {} },
    actor.actor,
    actor.place.workspaceId,
    question,
  );

const tool = (name: string, input: unknown): FakeTurn => ({ steps: [{ tool: name, input }] });

/** A turn that answers with the result the query returned, named when the model "writes" it. */
function answerCiting(program: (resultId: string) => string): FakeTurn {
  // The fake model turns its input to text at the call, so the id is put in then.
  return tool('answer', { program: { toJSON: () => program(lastResult()) } });
}

const others = {
  href: undefined as string | undefined,
  contacts: [{ name: 'Olan Owner', email: 'olan@test.local' }],
};
const owners = { ...others, href: '/o/o/models' };

const start = (
  place: Awaited<ReturnType<typeof workspace>>['place'],
  more: { models?: typeof others; manageSources?: boolean; onStarted?: (id: string) => void } = {},
) =>
  show(
    <Start
      place={place}
      models={more.models ?? owners}
      manageSources={more.manageSources ?? true}
      sourcesLink={(label) => <a href="/sources">{label}</a>}
      onStarted={more.onStarted ?? (() => {})}
    />,
  );

const thread = (
  place: Awaited<ReturnType<typeof workspace>>['place'],
  conversationId: string,
  models = owners,
) =>
  show(
    <Thread
      place={place}
      conversationId={conversationId}
      models={models}
      onChanged={() => {}}
      onDeleted={() => {}}
      newConversation={<a href="/new">{words.newConversation}</a>}
    />,
  );

const composer = () => screen.queryByRole('textbox');

describe('before a question can be asked', () => {
  test('no data source: an admin gets the link, others are told who can', async () => {
    const at = await workspace({ tables: null });
    start(at.place);
    await see(words.setup.noSource);
    expect(screen.getByRole('link', { name: words.setup.connect })).toBeTruthy();
    expect(composer()).toBeNull();
    cleanup();
    start(at.place, { manageSources: false });
    await see(words.setup.askAdmin);
    expect(screen.queryByRole('link', { name: words.setup.connect })).toBeNull();
  });

  test('no allowed table: says so, with the way to choose them', async () => {
    const at = await workspace({ tables: [] });
    start(at.place);
    await see(words.setup.noTables);
    expect(screen.getByRole('link', { name: words.setup.chooseTables })).toBeTruthy();
    expect(composer()).toBeNull();
  });

  test('no model provider: a link for who can set it up, names for who cannot', async () => {
    const at = await workspace({ model: false });
    start(at.place);
    await see(words.setup.noModel);
    const link = screen.getByRole('link', { name: words.setup.setModel });
    expect(link.getAttribute('href')).toBe('/o/o/models');
    expect(composer()).toBeNull();
    cleanup();
    start(at.place, { models: others });
    await see('Olan Owner (olan@test.local)');
    expect(screen.queryByRole('link', { name: words.setup.setModel })).toBeNull();
  });

  test('suggested questions come from the allowed tables, and one press asks', async () => {
    const at = await workspace({ tables: ['orders'] });
    let started = '';
    start(at.place, {
      onStarted: (id) => {
        started = id;
      },
    });
    await press('How many orders were there each month?');
    await waitFor(() => expect(started).not.toBe(''));
    expect(screen.queryByText('customers', { exact: false })).toBeNull();
  });
});

describe('while an answer is made', () => {
  test('stop, then ask again', async () => {
    const at = await workspace();
    const { conversation } = await asks(at, 'How many orders?');
    thread(at.place, conversation.id);
    await see(words.steps.waiting);
    expect(composer()).toBeTruthy();
    expect(button(words.send)).toBeNull();
    await press(words.stop);
    await see(words.stopped);
    await press(words.askAgain);
    await see(words.steps.waiting);
    expect(screen.getAllByText('How many orders?', { selector: 'p' })).toHaveLength(2);
  });

  test('a lost network is said, and the answer still arrives', async () => {
    const at = await workspace();
    const { conversation, run } = await asks(at, 'How many orders?');
    thread(at.place, conversation.id);
    await see(words.steps.waiting);
    // Nothing gets through meanwhile, or the thread is connected again before anyone reads it.
    const through = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;
    try {
      window.dispatchEvent(new Event('offline'));
      await see(words.reconnecting);
      await work(run.id, [tool('answer', { limit: 'Nothing to count.' })]);
    } finally {
      globalThis.fetch = through;
    }
    window.dispatchEvent(new Event('online'));
    await see('Nothing to count.');
    expect(screen.queryByText(words.reconnecting)).toBeNull();
  });

  test('an answer that could not be fetched at the end is fetched again', async () => {
    const at = await workspace();
    const { conversation, run } = await asks(at, 'How many orders?');
    thread(at.place, conversation.id);
    await see(words.steps.waiting);
    const through = globalThis.fetch;
    let missed = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (missed === 0 && new Request(input, init).url.endsWith(conversation.id)) {
        missed += 1;
        return new Response('', { status: 502 });
      }
      return through(input, init);
    }) as typeof fetch;
    try {
      await work(run.id, [tool('answer', { limit: 'Nothing to count.' })]);
      await see('Nothing to count.');
      expect(missed).toBe(1);
    } finally {
      globalThis.fetch = through;
    }
  });

  test('a clarifying question is answered in place', async () => {
    const at = await workspace();
    const { conversation, run } = await asks(at, 'How are sales?');
    await work(run.id, [tool('ask_person', { question: 'Sales of which year?' })]);
    thread(at.place, conversation.id);
    await see('Sales of which year?');
    await see(words.asks);
    const reply = screen.getByLabelText(words.reply);
    expect(document.activeElement).toBe(reply);
    fireEvent.change(reply, { target: { value: '2024' } });
    await press(words.send);
    await see(words.steps.waiting);
    expect(screen.getByText('2024', { selector: 'p' })).toBeTruthy();
  });

  test('an answer shows its chart, what was read, its SQL and the model', async () => {
    const at = await workspace();
    const { conversation, run } = await asks(at, 'Who buys?');
    const [source] = await api.database.db
      .select()
      .from(dataSources)
      .where(eq(dataSources.workspaceId, at.place.workspaceId));
    const sql = 'select name, id from shop.customers order by id';
    await work(run.id, [
      tool('execute_query', { dataSourceId: source?.id, sql }),
      answerCiting((id) => `root = Stack([rows])\nrows = DataTable("${id}")`),
    ]);
    thread(at.place, conversation.id);
    await see('Ann');
    fireEvent.click(await see(words.details.title));
    expect(await see(sql)).toBeTruthy();
    expect(screen.getByText('shop.customers')).toBeTruthy();
    expect(screen.getByText('Shop')).toBeTruthy();
    expect(screen.getByText('anthropic / fake-model')).toBeTruthy();
    expect(screen.getByText(words.details.sql)).toBeTruthy();
    expect(screen.getByRole('button', { name: MESSAGES.en.copySql })).toBeTruthy();
    expect(screen.getByText(words.details.asked)).toBeTruthy();
    expect(screen.getByText('(UTC)', { exact: false })).toBeTruthy();
    expect(screen.getByText(words.details.zone)).toBeTruthy();
    expect(screen.queryByText(words.madeUp)).toBeNull();
  });
});

async function source(at: Awaited<ReturnType<typeof workspace>>) {
  const [found] = await api.database.db
    .select()
    .from(dataSources)
    .where(eq(dataSources.workspaceId, at.place.workspaceId));
  return found?.id;
}

test('beside real data, each question on made-up data says so', () => {
  const made = { kind: 'count' as const, table: 'orders' };
  show(
    <ExampleQuestions
      setup={{
        hasModel: true,
        dataSources: [
          { id: 'a', name: 'Sample', sample: true, allowedTables: 1 },
          { id: 'b', name: 'Shop', sample: false, allowedTables: 1 },
        ],
        exampleQuestions: [
          { ...made, dataSourceId: 'a' },
          { ...made, dataSourceId: 'b' },
        ],
      }}
      onAsk={async () => {}}
    />,
  );
  expect(screen.getAllByText(words.madeUp)).toHaveLength(1);
});

test('the statement behind the answer comes first, and attempts fold behind their count', async () => {
  const at = await workspace();
  const { conversation, run } = await asks(at, 'Who buys?');
  const dataSourceId = await source(at);
  const sql = 'select name from shop.customers';
  await work(run.id, [
    tool('execute_query', { dataSourceId, sql: 'delete from shop.customers' }),
    tool('execute_query', { dataSourceId, sql: 'select id from shop.orders' }),
    tool('execute_query', { dataSourceId, sql }),
    answerCiting((id) => `root = Stack([rows])\nrows = DataTable("${id}")`),
  ]);
  thread(at.place, conversation.id);
  fireEvent.click(await see(words.details.title));
  const statements = (await screen.findAllByText(/shop\./, { selector: 'code' })).map(
    (each) => each.textContent,
  );
  expect(statements).toEqual([sql, 'select id from shop.orders', 'delete from shop.customers']);
  const folded = screen.getByText('Attempts that did not run: 1');
  const attempt = screen.getByText('delete from shop.customers');
  expect(folded.closest('details')?.open).toBe(false);
  expect(folded.closest('details')?.contains(attempt)).toBe(true);
});

describe('the next step under a failed question', () => {
  async function failed(code: string) {
    const at = await workspace();
    const { conversation, run } = await asks(at, 'How many orders?');
    await endRun(api.database.db, run.id, { status: 'failed', code, message: 'x' });
    thread(at.place, conversation.id);
    await see(words.failure.title);
    return at;
  }

  test('a conversation that is too long offers a new one', async () => {
    await failed('model_context_too_long');
    expect(screen.getByRole('link', { name: words.newConversation })).toBeTruthy();
    expect(button(words.askAgain)).toBeNull();
    expect(button(words.editQuestion)).toBeNull();
  });

  test.each(['model_refused', 'step_limit', 'time_limit', 'token_limit', 'no_answer'])(
    '%s offers to edit the question, which goes back into the box',
    async (code) => {
      await failed(code);
      expect(button(words.askAgain)).toBeNull();
      await press(words.editQuestion);
      const box = screen.getByLabelText(words.question) as HTMLTextAreaElement;
      await waitFor(() => expect(box.value).toBe('How many orders?'));
      expect(document.activeElement === box).toBe(true);
    },
  );

  test('any other failure offers to ask again', async () => {
    await failed('worker_lost');
    expect(button(words.askAgain)).toBeTruthy();
    expect(button(words.editQuestion)).toBeNull();
  });
});

test('an expired result of an earlier question can be asked again', async () => {
  const at = await workspace();
  const { conversation, run } = await asks(at, 'Who buys?');
  await work(run.id, [
    tool('execute_query', {
      dataSourceId: await source(at),
      sql: 'select name from shop.customers',
    }),
    answerCiting((id) => `root = Stack([rows])\nrows = DataTable("${id}")`),
  ]);
  const later = await askQuestion(at.place, conversation.id, 'And the orders?');
  await endRun(api.database.db, later.id, { status: 'cancelled' });
  await api.database.db.delete(queryResults);
  thread(at.place, conversation.id);
  await see(MESSAGES.en.expired);
  // Rows that are gone can be neither saved nor downloaded.
  await waitFor(() => expect(button(en.reports.save) === null).toBe(true));
  expect(screen.queryByRole('button', { name: /CSV/ })).toBeNull();
  // One under the expired answer, and one under the question that was stopped.
  await waitFor(() =>
    expect(screen.getAllByRole('button', { name: words.askAgain })).toHaveLength(2),
  );
});

test('a stated limit offers up to two other questions', async () => {
  const at = await workspace();
  const { conversation, run } = await asks(at, 'How many returns?');
  await work(run.id, [tool('answer', { limit: 'There is no table of returns.' })]);
  thread(at.place, conversation.id);
  await see(words.exampleQuestions.title);
  const section = screen.getByText(words.exampleQuestions.title).parentElement;
  const buttons = section?.querySelectorAll('button');
  expect(buttons).toHaveLength(2);
  fireEvent.click(buttons?.[0] as HTMLElement);
  await see(words.steps.waiting);
});

test('a finished step is said as done', async () => {
  const at = await workspace();
  const { conversation, run } = await asks(at, 'How many orders?');
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const model = createFakeAdapter([
    tool('search_schema', { query: 'orders' }),
    tool('answer', { limit: 'Done.' }),
  ]);
  let calls = 0;
  const working = work(run.id, [], {
    ...model.adapter,
    async *chatStream(options) {
      if (calls++ === 1) await held;
      yield* model.adapter.chatStream(options);
    },
  });
  thread(at.place, conversation.id);
  await see(words.stepsDone.search_schema);
  expect(screen.queryByText(words.steps.search_schema)).toBeNull();
  release();
  await working;
});

test('a long conversation shows its latest ten questions, and the earlier ones on request', async () => {
  const at = await workspace();
  const first = await asks(at, 'Question 1');
  const stop = (id: string) => endRun(api.database.db, id, { status: 'cancelled' });
  await stop(first.run.id);
  for (let n = 2; n <= 12; n++) {
    await stop((await askQuestion(at.place, first.conversation.id, `Question ${n}`)).id);
  }
  thread(at.place, first.conversation.id);
  await see('Question 12');
  const shown = () => [...document.querySelectorAll('ol > li p.whitespace-pre-wrap')];
  expect(shown().map((each) => each.textContent)).toEqual(
    Array.from({ length: 10 }, (_, at) => `Question ${at + 3}`),
  );
  await press(words.showEarlier);
  expect(shown()).toHaveLength(12);
  expect(document.activeElement?.textContent).toContain('Question 1');
  expect(button(words.showEarlier)).toBeNull();
});

test('deleting says what is deleted on its button', () => {
  // Thai compounds carry word joiners, which are not part of the words.
  const said = [en.conversations.deleteConfirm, th.conversations.deleteConfirm];
  expect(said.map((each) => each.replaceAll('\u2060', ''))).toEqual([
    'Delete conversation',
    'ลบบทสนทนา',
  ]);
});

test('a reader of an answer is told of AI, not of a model, and of SQL statements', () => {
  // The provider's own "model name" is a setting, not who wrote the answer.
  const { model_setup: _, ...failure } = th.conversations.failure;
  const words = JSON.stringify([{ ...th.conversations, failure }, MESSAGES.th]).replaceAll(
    '\u2060',
    '',
  );
  expect(words).not.toContain('โมเดล');
  expect(words).not.toContain('คำสั่งค้น');
  expect(words).toContain('คำสั่ง SQL');
});

test('made-up sample data is marked where its answers and example questions show', async () => {
  const at = await workspace();
  await api.database.db
    .update(dataSources)
    .set({ sample: true })
    .where(eq(dataSources.workspaceId, at.place.workspaceId));
  start(at.place);
  await see(en.dataSources.sample.madeUp);
  // Only made-up data: the screen says it once, not on each question.
  expect(screen.queryByText(words.madeUp)).toBeNull();
  cleanup();
  const { conversation, run } = await asks(at, 'Who buys?');
  const [source] = await api.database.db
    .select()
    .from(dataSources)
    .where(eq(dataSources.workspaceId, at.place.workspaceId));
  await work(run.id, [
    tool('execute_query', { dataSourceId: source?.id, sql: 'select id from shop.customers' }),
    answerCiting((id) => `root = Stack([rows])\nrows = DataTable("${id}")`),
  ]);
  thread(at.place, conversation.id);
  expect((await screen.findAllByText(words.madeUp, {}, { timeout: 8000 })).length).toBeGreaterThan(
    0,
  );
});

test('a question that looks like a date stays as typed, and a date of a result reads in words', async () => {
  const at = await workspace();
  const { conversation, run } = await asks(at, '2024-03-01');
  const [source] = await api.database.db
    .select()
    .from(dataSources)
    .where(eq(dataSources.workspaceId, at.place.workspaceId));
  await work(run.id, [
    tool('execute_query', { dataSourceId: source?.id, sql: 'select placed from shop.orders' }),
    answerCiting((id) => `root = Stack([rows])\nrows = DataTable("${id}")`),
  ]);
  thread(at.place, conversation.id);
  expect(await screen.findByText('1 Mar 2024', { selector: 'td' }, { timeout: 8000 })).toBeTruthy();
  expect(screen.getByRole('heading', { level: 1, name: '2024-03-01' })).toBeTruthy();
});

test('a failed run says why, what to do, and can be asked again', async () => {
  const at = await workspace();
  const { conversation, run } = await asks(at, 'How many orders?');
  await endRun(api.database.db, run.id, {
    status: 'failed',
    code: 'model_rate_limited',
    message: 'x',
  });
  thread(at.place, conversation.id);
  await see(words.failure.model_rate_limited);
  await see(words.failure.model_rate_limitedNext);
  await press(words.askAgain);
  await see(words.steps.waiting);
});

describe('each reason for failure has a next step', () => {
  const codes: [string, keyof typeof words.failure][] = [
    ['access_lost', 'access_lost'],
    ['time_limit', 'time_limit'],
    ['step_limit', 'step_limit'],
    ['token_limit', 'token_limit'],
    ['no_answer', 'no_answer'],
    ['worker_lost', 'worker_lost'],
    ['no_model', 'no_model'],
    ['model_rate_limited', 'model_rate_limited'],
    ['model_overloaded', 'model_unavailable' as never],
    ['model_timeout', 'model_unavailable' as never],
    ['model_provider_error', 'model_unavailable' as never],
    ['model_unreachable', 'model_unavailable' as never],
    ['model_failed', 'model_unavailable' as never],
    ['model_aborted', 'model_unavailable' as never],
    ['model_auth_failed', 'model_setup' as never],
    ['model_model_not_found', 'model_setup' as never],
    ['model_address_refused', 'model_setup' as never],
    ['model_bad_request', 'model_setup' as never],
    ['model_context_too_long', 'model_context_too_long'],
    ['model_refused', 'model_refused'],
    ['internal', 'unknown'],
  ];
  test.each(codes)('%s', (code, key) => {
    show(<Failure code={code} models={others} />);
    const said = words.failure as Record<string, string>;
    expect(screen.getByText(said[key] ?? '')).toBeTruthy();
    expect(screen.getByText(said[`${key}Next`] ?? '')).toBeTruthy();
  });

  test('the model settings are linked for who can change them, else names are given', () => {
    show(<Failure code="model_auth_failed" models={owners} />);
    expect(screen.getByRole('link', { name: words.setup.setModel }).getAttribute('href')).toBe(
      '/o/o/models',
    );
    cleanup();
    show(<Failure code="no_model" models={others} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('olan@test.local', { exact: false })).toBeTruthy();
  });
});

test('a viewer sees no composer and is told why', async () => {
  const at = await workspace();
  const person = await api.signIn('Vee Viewer');
  const { db } = api.database;
  const [member] = await db
    .insert(organizationMembers)
    .values({ organizationId: at.place.organizationId, userId: person.userId, role: 'member' })
    .returning();
  await db
    .insert(workspaceMembers)
    .values({ ...at.place, memberId: member?.id ?? '', role: 'viewer' });

  const root = createRootRoute({ component: Outlet });
  const route = createRoute({
    getParentRoute: () => root,
    path: '/',
    component: () => (
      <ConversationsLayout>
        <NewConversation />
      </ConversationsLayout>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  show(
    <OrganizationContext
      value={{
        user: { name: person.name, email: person.email },
        memberId: member?.id ?? '',
        contacts: [{ name: 'Olan Owner', email: 'olan@test.local', role: 'owner' }],
        organization: { id: at.place.organizationId, name: 'Acme', role: 'member' },
        organizations: [],
        workspaces: [],
        workspace: { id: at.place.workspaceId, name: 'Sales', timeZone: 'UTC', role: 'viewer' },
        reload: async () => {},
      }}
    >
      <RouterProvider router={router as never} />
    </OrganizationContext>,
  );
  await see(words.setup.viewer);
  await see('Olan Owner (olan@test.local)');
  expect(composer()).toBeNull();
  expect(button(words.send)).toBeNull();
});

function GrowingPage({ lines }: { lines: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useFollowBottom(ref, true);
  const text = Array.from({ length: lines }, (_, at) => `line ${at}`);
  return (
    <div ref={ref}>
      {text.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </div>
  );
}

describe('following the reader', () => {
  test('new text keeps the end in view, until the reader scrolls up', async () => {
    const height = { value: 1000 };
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      get: () => height.value,
    });
    const scrolled = { y: 0 };
    Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrolled.y });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 500 });
    const to = spyOn(window, 'scrollTo').mockImplementation(() => {});
    const { rerender } = render(<GrowingPage lines={1} />);
    to.mockClear();

    // At the end: new text is followed.
    scrolled.y = 500;
    window.dispatchEvent(new Event('scroll'));
    rerender(<GrowingPage lines={2} />);
    await waitFor(() => expect(to).toHaveBeenCalledWith(0, 1000));

    // Scrolled up: nothing pulls them down.
    to.mockClear();
    scrolled.y = 100;
    window.dispatchEvent(new Event('scroll'));
    height.value = 2000;
    rerender(<GrowingPage lines={5} />);
    await Bun.sleep(30);
    expect(to).not.toHaveBeenCalled();

    to.mockRestore();
    delete (document.documentElement as { scrollHeight?: number }).scrollHeight;
  });
});
