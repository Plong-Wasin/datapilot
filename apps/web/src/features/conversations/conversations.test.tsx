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
import { startApi } from '../../test/api';
import { dataDeps } from '../../test/data-deps';
import { cleanup, fireEvent, render, screen, waitFor } from '../../test/dom';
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
async function work(runId: string, turns: FakeTurn[]) {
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
        adapter: model.adapter,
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
    window.dispatchEvent(new Event('offline'));
    await see(words.reconnecting);
    await work(run.id, [tool('answer', { limit: 'Nothing to count.' })]);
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
    expect(screen.queryByText(words.madeUp)).toBeNull();
  });
});

test('made-up sample data is marked where its answers and example questions show', async () => {
  const at = await workspace();
  await api.database.db
    .update(dataSources)
    .set({ sample: true })
    .where(eq(dataSources.workspaceId, at.place.workspaceId));
  start(at.place);
  await see(en.dataSources.sample.madeUp);
  expect(screen.getAllByText(words.madeUp).length).toBeGreaterThan(0);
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
  await endRun(api.database.db, run.id, { status: 'failed', code: 'time_limit', message: 'x' });
  thread(at.place, conversation.id);
  await see(words.failure.time_limit);
  await see(words.failure.time_limitNext);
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
        contacts: [],
        organization: { id: at.place.organizationId, name: 'Acme', role: 'member' },
        organizations: [],
        workspaces: [],
        workspace: { id: at.place.workspaceId, name: 'Sales', role: 'viewer' },
        reload: async () => {},
      }}
    >
      <RouterProvider router={router as never} />
    </OrganizationContext>,
  );
  await see(words.setup.viewer);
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
