// The conversation browser flow, run by `bun run flow:conversations` against the production build: an
// analyst asks, watches the steps, loses the network, reloads in the middle, reads a chart and its
// SQL, stops, asks again and answers a clarifying question. Every state is shot in both languages
// at phone and desktop size. The agent runs in this process on a scripted model; no provider is
// called. Needs the test PostgreSQL and, once, `bunx playwright-core install --only-shell chromium`.
import { mkdirSync, rmSync } from 'node:fs';
import { createFakeAdapter, type FakeStep, type FakeTurn } from '@datapilot/ai/testing';
import { createApi } from '@datapilot/api';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import {
  askQuestion,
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
  agentRuns,
  dataSources,
  modelChoices,
  organizationMembers,
  providerConnections,
  queryResults,
  workspaceMembers,
} from '@datapilot/db';
import { createTestDatabase } from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import { type Browser, chromium, type Page } from 'playwright-core';
import { createAuth } from '../../../api/src/auth/index.ts';
import { MESSAGES } from '../features/answer/messages';
import { fill } from '../i18n';
import { en } from '../i18n/en';
import { dataDeps } from './data-deps';
import { flowKit, SIZES, whileHeld } from './flow-kit';

const root = new URL('../../', import.meta.url).pathname;
const shots = process.env.SHOTS_DIR ?? `${root}../../.local/screenshots/14-conversations`;
const WEB_PORT = 4500 + Math.floor(Math.random() * 500);
const WEB = `http://localhost:${WEB_PORT}`;
const PASSWORD = 'correct-horse-battery';
const words = en.conversations;

const { problems, shoot, person, taken } = flowKit(shots);
rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });

const database = await createTestDatabase();
const { db } = database;
const customer = await createPostgresFixture();
await customer.admin.query(`
  delete from shop.orders;
  insert into shop.customers values (3, 'สำนักงานไปรษณีย์จังหวัดนครศรีธรรมราช');
  insert into shop.orders (id, customer_id, total, placed)
  select n, 1 + n % 3, 800 + (n * 137) % 900, date '2026-07-01' + (n % 170)
  from generate_series(1, 400) as n;
  analyze;
`);
const auth = createAuth({
  db,
  secret: 'a-secret-that-is-only-for-tests-0123456789',
  appUrl: WEB,
  trustedProxies: ['127.0.0.1'],
});
const data = dataDeps(database, { allow: ['127.0.0.1/32'] }).data;

// The worker: each question takes the next script. A held call waits for the flow to let it go.
type Script = { turns: FakeTurn[]; held?: number[] };
const scripts: Script[] = [];
/** Lets go of the held model call that is waiting, once one is. */
let letGo: (() => void) | undefined;
let lastResult = 'none';

function scripted({ turns, held = [] }: Script) {
  const model = createFakeAdapter(turns);
  let calls = 0;
  const adapter: typeof model.adapter = {
    ...model.adapter,
    async *chatStream(options) {
      lastResult =
        options.messages
          .map((message) => /"resultId":"([^"]+)"/.exec(String(message.content))?.[1])
          .findLast(Boolean) ?? 'none';
      if (held.includes(calls++)) {
        await new Promise<void>((resolve) => {
          letGo = resolve;
          options.request?.signal?.addEventListener('abort', () => {
            if (letGo === resolve) letGo = undefined;
            resolve();
          });
        });
      }
      yield* model.adapter.chatStream(options);
    },
  };
  return adapter;
}

/** The screen can be ready before the call it waits on has started: wait for that call. */
async function release() {
  for (let waited = 0; !letGo; waited += 50) {
    if (waited > 30_000) throw new Error('Flow failed: no model call is held');
    await Bun.sleep(50);
  }
  letGo();
  letGo = undefined;
}

async function work(runId: string) {
  const script = scripts.shift();
  // Without a script the run stays queued, as when no worker is free.
  if (!script) return;
  const adapter = scripted(script);
  await executeRun(
    {
      db,
      announcer: { publish: async () => {}, subscribe: async () => () => {}, close: () => {} },
      logger: createLogger({ write: () => {} }),
      models: async () => ({
        adapter,
        used: () => ({ provider: 'anthropic', model: 'scripted-model' }),
      }),
      limits: { ...DEFAULT_RUN_LIMITS, heartbeatMs: 100 },
      ...createAnalyst(data),
    },
    runId,
  );
}

const api = createApi({
  logger: createLogger({ write: () => {} }),
  checkDatabase: database.ping,
  checkRedis: async () => {},
  ...dataDeps(database, { allow: ['127.0.0.1/32'] }),
  db,
  auth,
  appUrl: WEB,
  behindProxy: true,
  runs: {
    announcer: { publish: async () => {}, subscribe: async () => () => {}, close: () => {} },
    enqueue: async (runId) => {
      void work(runId);
    },
    pollMs: 100,
  },
}).listen({ hostname: '127.0.0.1', port: 0 });
const web = Bun.spawn(['bun', 'serve.ts'], {
  cwd: root,
  env: {
    ...process.env,
    WEB_PORT: String(WEB_PORT),
    API_URL: `http://127.0.0.1:${api.server?.port}`,
  },
  stdout: 'pipe',
  stderr: 'inherit',
});

async function account(name: string, email: string) {
  const { user } = await auth.api.signUpEmail({ body: { name, email, password: PASSWORD } });
  return user.id;
}

const see = (page: Page, text: string) =>
  page.getByText(text, { exact: false }).filter({ visible: true }).first().waitFor();
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const check = (condition: unknown, what: string) => {
  if (!condition) throw new Error(`Flow failed: ${what}`);
};

async function signIn(page: Page, email: string) {
  await page.goto('/sign-in');
  await page.getByLabel(en.auth.email).fill(email);
  await page.getByLabel(en.auth.password).fill(PASSWORD);
  await button(page, en.auth.signIn).click();
  await page.waitForURL((url) => url.pathname !== '/sign-in');
}

const call = (tool: string, input: unknown): FakeStep => ({ tool, input });
const one = (step: FakeStep): FakeTurn => ({ steps: [step] });
const MONTHLY =
  "select date_trunc('month', placed)::date as month, sum(total) as total\nfrom shop.orders\ngroup by 1\norder by 1";

let browser: Browser | undefined;
try {
  const ownerId = await account('Ada Owner', 'ada@test.local');
  const analystId = await account('Ann Analyst', 'ann@test.local');
  const viewerId = await account('Vee Viewer', 'vee@test.local');
  const { id: organizationId } = await createOrganization(db, ownerId, {
    name: 'Siam Post Analytics',
  });
  const owner = await loadActor(db, ownerId, organizationId);
  const { id: workspaceId } = await createWorkspace(db, owner, {
    name: 'ฝ่ายขาย',
    timeZone: 'Asia/Bangkok',
  });
  for (const [userId, role] of [
    [analystId, 'analyst'],
    [viewerId, 'viewer'],
  ] as const) {
    const [member] = await db
      .insert(organizationMembers)
      .values({ organizationId, userId, role: 'member' })
      .returning();
    if (!member) throw new Error('no member');
    await db
      .insert(workspaceMembers)
      .values({ organizationId, workspaceId, memberId: member.id, role });
  }
  const analystActor = await loadActor(db, analystId, organizationId);
  const base = `/o/${organizationId}/w/${workspaceId}/conversations`;

  browser = await chromium.launch();
  await web.stdout.getReader().read(); // "web listening on …"
  const options = {
    baseURL: WEB,
    viewport: SIZES.desktop,
    locale: 'en-US',
    reducedMotion: 'reduce' as const,
  };
  const adminContext = await browser.newContext(options);
  const analystContext = await browser.newContext(options);
  const admin = await person(adminContext);
  const analyst = await person(analystContext);
  const viewer = await person(await browser.newContext(options));
  await signIn(admin, 'ada@test.local');
  await signIn(analyst, 'ann@test.local');
  await signIn(viewer, 'vee@test.local');

  await viewer.goto(base);
  await see(viewer, words.setup.viewer);
  check((await viewer.getByRole('textbox').count()) === 0, 'a viewer has a composer');
  await shoot(viewer, '01-viewer');

  // Nothing is set up yet.
  await admin.goto(base);
  await see(admin, words.setup.noSource);
  await see(admin, words.setup.noModel);
  await shoot(admin, '02-no-data-source-no-model-admin');
  await analyst.goto(base);
  await see(analyst, words.setup.noSource);
  await shoot(analyst, '03-no-data-source-no-model-analyst');

  const reader = await customer.reader();
  const source = await createDataSource(data, owner, workspaceId, {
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
    data,
    {
      enqueue: async (id) => {
        syncId = id;
      },
    },
    owner,
    workspaceId,
    source.id,
  );
  await runSync(data, syncId, { lastAttempt: true });
  await admin.reload();
  await see(admin, words.setup.noTables);
  await shoot(admin, '04-no-tables-admin');
  await setAllowedTables(db, owner, workspaceId, source.id, [
    { schema: 'shop', name: 'customers' },
    { schema: 'shop', name: 'orders' },
  ]);
  await admin.reload();
  await see(admin, words.setup.noModel);
  await shoot(admin, '05-no-model-admin');
  await analyst.reload();
  await see(analyst, 'ada@test.local');
  await shoot(analyst, '06-no-model-analyst');

  const [connection] = await db
    .insert(providerConnections)
    .values({ organizationId, name: 'Local', provider: 'ollama', baseUrl: 'http://127.0.0.1:9' })
    .returning();
  await db
    .insert(modelChoices)
    .values({ organizationId, position: 0, connectionId: connection?.id, model: 'scripted' });
  await analyst.reload();
  await analyst.getByLabel(words.question).waitFor();
  await see(analyst, words.listEmpty);
  await shoot(analyst, '07-new-conversation');
  await whileHeld(
    analyst,
    '**/example-questions',
    'GET',
    () => analyst.reload(),
    async () => {
      await analyst.getByRole('heading', { name: words.newConversation, level: 1 }).waitFor();
      await see(analyst, en.app.loading);
      await shoot(analyst, '08-loading');
    },
  );

  // Ask; the worker has not started. Then watch the steps, held before the second one.
  const chartProgram = {
    toJSON: () =>
      `root = Stack([summary, latest, trend, rows])\nsummary = Text("Order totals by month, Jul to Dec 2026 (Asia/Bangkok). Every order is counted.")\nlatest = MetricCard("ยอดสั่งซื้อ เดือนล่าสุด", "${lastResult}", "total", 5, "บาท")\ntrend = Chart("bar", "${lastResult}", "month", ["total"], "Order total by month", ["Month", "Order total (THB)"])\nrows = DataTable("${lastResult}")`,
  };
  const answering: Script = {
    turns: [
      one(call('search_schema', { query: 'orders' })),
      one(call('execute_query', { dataSourceId: source.id, sql: 'select nothing from nowhere' })),
      one(call('execute_query', { dataSourceId: source.id, sql: MONTHLY })),
      one(call('answer', { program: chartProgram })),
    ],
    held: [2],
  };
  await analyst.getByLabel(words.question).fill('What did orders add up to each month?');
  await button(analyst, words.send).click();
  await see(analyst, words.steps.waiting);
  await shoot(analyst, '09-waiting');
  // The job arrives late, as `recoverRuns` would bring it.
  scripts.push(answering);
  const [queued] = await db.select().from(agentRuns).where(eq(agentRuns.status, 'queued'));
  const runId = queued?.id;
  check(runId, 'no queued run');
  void work(runId ?? '');
  await see(analyst, words.stepsDone.execute_query);
  await shoot(analyst, '10-steps');

  await analystContext.setOffline(true);
  await see(analyst, words.reconnecting);
  await shoot(analyst, '11-reconnecting');
  await analystContext.setOffline(false);
  await analyst.getByText(words.reconnecting).waitFor({ state: 'hidden' });

  // Reload in the middle: the steps come back, and the run goes on.
  await analyst.reload();
  await see(analyst, words.stepsDone.search_schema);
  await release();
  await see(analyst, 'Order totals by month');
  // Icons are SVG too: wait for the rows themselves.
  await analyst.getByText(MESSAGES.en.loading).first().waitFor({ state: 'hidden' });
  await analyst.locator('main figure').first().waitFor();
  // The table of the charted result is the chart's own: one table, folded.
  check((await analyst.locator('main table').count()) === 1, 'the result is tabled twice');
  await shoot(analyst, '12-answer-chart');
  await analyst.getByText(MESSAGES.en.asTable).click();
  await see(analyst, 'Jul 2026');
  await shoot(analyst, '12-answer-chart-as-table');
  await analyst.getByText(words.details.title).click();
  await see(analyst, 'group by 1');
  await see(analyst, words.details.sql);
  check(
    (await analyst.getByText('GMT+', { exact: false }).count()) === 0,
    'a date was reformatted',
  );
  await see(analyst, 'anthropic / scripted-model');
  await shoot(analyst, '13-answer-details-sql');
  await analyst.emulateMedia({ colorScheme: 'dark' });
  await shoot(analyst, '14-answer-details-dark');
  await analyst.emulateMedia({ colorScheme: 'light' });
  await analyst.getByText(fill(words.details.attempts, { count: '1' })).click();
  await see(analyst, 'select nothing from nowhere');
  await shoot(analyst, '14-answer-details-attempts');
  const chartUrl = analyst.url();

  // Scrolled up while an answer is made: new text does not pull the reader down.
  scripts.push({ turns: [one(call('search_schema', { query: 'x' }))], held: [0, 1] });
  await analyst.getByLabel(words.question).fill('And how many customers are there?');
  await button(analyst, words.send).click();
  await see(analyst, words.steps.thinking);
  await analyst.evaluate(() => window.scrollTo(0, 0));
  await analyst.waitForTimeout(300);
  await release();
  await see(analyst, words.stepsDone.search_schema);
  await analyst.waitForTimeout(500);
  check((await analyst.evaluate(() => window.scrollY)) === 0, 'pulled down while reading above');
  // The script has no second turn, so this run fails.
  await release();

  // Stop one, and ask again.
  await see(analyst, words.failure.title);
  await shoot(analyst, '15-failed-internal');
  scripts.push({ turns: [one(call('answer', { limit: 'x' }))], held: [0] });
  await button(analyst, words.askAgain).click();
  await see(analyst, words.steps.thinking);
  await button(analyst, words.stop).click();
  await see(analyst, words.stopped);
  await shoot(analyst, '16-stopped');
  scripts.push({
    turns: [
      one(
        call('answer', {
          limit: 'There is no table of returns, so returns cannot be counted.',
        }),
      ),
    ],
  });
  await button(analyst, words.askAgain).click();
  await see(analyst, 'no table of returns');
  await see(analyst, words.exampleQuestions.title);
  const offered = analyst.locator('section:has(> h2) li button');
  check((await offered.count()) === 2, 'a stated limit offers two other questions');
  await shoot(analyst, '17-asked-again-limit');

  // A clarifying question, answered in place.
  await analyst.goto(base);
  scripts.push({
    turns: [one(call('ask_person', { question: 'ยอดขายของปีไหน 2025 หรือ 2026?' }))],
  });
  await analyst.getByLabel(words.question).fill('ยอดขายเป็นอย่างไรบ้าง');
  await analyst.getByLabel(words.question).press('Enter');
  await see(analyst, words.asks);
  await analyst.getByLabel(words.reply).waitFor();
  await shoot(analyst, '18-clarifying-question');
  scripts.push({ turns: [one(call('answer', { limit: 'ปี 2026 มีข้อมูลตั้งแต่เดือนกรกฎาคม' }))] });
  await analyst.getByLabel(words.reply).fill('2026');
  await button(analyst, words.send).click();
  await see(analyst, 'ตั้งแต่เดือนกรกฎาคม');
  await shoot(analyst, '19-clarification-answered');

  // Every other reason a run fails.
  const failures = [
    'access_lost',
    'time_limit',
    'step_limit',
    'token_limit',
    'no_answer',
    'worker_lost',
    'no_model',
    'model_rate_limited',
    'model_unreachable',
    'model_auth_failed',
    'model_context_too_long',
    'model_refused',
  ];
  for (const code of failures) {
    const { conversation, run } = await startConversation(
      { db, enqueue: async () => {} },
      analystActor,
      workspaceId,
      `Failure: ${code}`,
    );
    await endRun(db, run.id, { status: 'failed', code, message: code });
    await analyst.goto(`${base}/${conversation.id}`);
    await see(analyst, words.failure.title);
    const next =
      code === 'model_context_too_long'
        ? analyst.locator('li a').filter({ hasText: words.newConversation })
        : button(
            analyst,
            ['model_refused', 'step_limit', 'time_limit', 'token_limit', 'no_answer'].includes(code)
              ? words.editQuestion
              : words.askAgain,
          );
    await next.waitFor();
    await shoot(analyst, `20-failed-${code}`);
    if (code === 'step_limit') {
      await next.click();
      await analyst.waitForTimeout(500);
      const value = await analyst.locator('textarea').inputValue();
      check(value === `Failure: ${code}`, `the box holds ${JSON.stringify(value)}`);
      await shoot(analyst, '20-edit-the-question');
    }
  }
  // The same, for an owner, who gets the way to the model settings.
  const own = await startConversation(
    { db, enqueue: async () => {} },
    owner,
    workspaceId,
    'Owner failure',
  );
  await endRun(db, own.run.id, { status: 'failed', code: 'model_auth_failed', message: 'x' });
  await admin.goto(`${base}/${own.conversation.id}`);
  await admin.getByRole('link', { name: words.setup.setModel }).waitFor();
  await shoot(admin, '21-failed-model-setup-owner');

  // Rename and delete.
  await analyst.goto(chartUrl);
  await button(analyst, words.rename).click();
  await analyst.getByLabel(words.name).fill('ยอดสั่งซื้อรายเดือน');
  await shoot(analyst, '22-rename');
  await button(analyst, en.app.save).click();
  await analyst.getByRole('heading', { name: 'ยอดสั่งซื้อรายเดือน', level: 1 }).waitFor();
  await button(analyst, words.delete).click();
  await see(analyst, words.deleteConsequence);
  await shoot(analyst, '23-delete-confirm');

  // Stored rows expire; the data source turns out to be the made-up sample.
  await db.update(dataSources).set({ sample: true }).where(eq(dataSources.id, source.id));
  await analyst.reload();
  await see(analyst, words.madeUp);
  await analyst.locator('main figure').first().waitFor();
  await shoot(analyst, '24-answer-made-up');
  await db.delete(queryResults);
  await analyst.reload();
  await see(analyst, MESSAGES.en.expired);
  check(
    (await analyst.getByText(MESSAGES.en.expired).count()) === 1,
    'one notice for each expired answer',
  );
  await shoot(analyst, '25-answer-expired');
  await analyst.goto(base);
  await see(analyst, en.dataSources.sample.madeUp);
  await shoot(analyst, '26-new-conversation-sample');

  // A result cut at the row limit.
  await analyst.goto(base);
  scripts.push({
    turns: [
      one(
        call('execute_query', {
          dataSourceId: source.id,
          sql: 'select a.id, b.total from shop.orders as a cross join shop.orders as b',
        }),
      ),
      one(
        call('answer', {
          program: { toJSON: () => `root = Stack([rows])\nrows = DataTable("${lastResult}")` },
        }),
      ),
    ],
  });
  await analyst.getByLabel(words.question).fill('List every order beside every total.');
  await button(analyst, words.send).click();
  await see(analyst, MESSAGES.en.truncated);
  await shoot(analyst, '28-truncated-result');

  // More than ten questions: the latest ten, and the rest on request.
  const long = await startConversation(
    { db, enqueue: async () => {} },
    analystActor,
    workspaceId,
    'Question 1',
  );
  await endRun(db, long.run.id, { status: 'cancelled' });
  for (let n = 2; n <= 12; n += 1) {
    const run = await askQuestion(
      { db, enqueue: async () => {} },
      analystActor,
      workspaceId,
      long.conversation.id,
      `Question ${n}`,
    );
    await endRun(db, run.id, { status: 'cancelled' });
  }
  await analyst.goto(`${base}/${long.conversation.id}`);
  await button(analyst, words.showEarlier).waitFor();
  await shoot(analyst, '29-show-earlier');
  await button(analyst, words.showEarlier).click();
  await see(analyst, 'Question 1');

  await analyst.goto(chartUrl);
  await button(analyst, words.delete).click();
  await button(analyst, words.deleteConfirm).click();
  await analyst.getByRole('heading', { name: words.newConversation, level: 1 }).waitFor();
  await analyst.goto(chartUrl);
  await see(analyst, en.errors.notFoundTitle);
  await shoot(analyst, '27-conversation-gone');

  console.log(`${taken()} screenshots in ${shots}`);
  if (problems.length > 0) throw new Error(`Flow failed:\n${problems.join('\n')}`);
  console.log('conversations flow passed');
} finally {
  await browser?.close();
  web.kill();
  await api.stop(true);
  await customer.drop();
  await database.drop();
}
process.exit(0);
