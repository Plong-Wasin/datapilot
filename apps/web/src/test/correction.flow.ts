// Correcting a definition from an answer, in a browser, run by `bun run flow:correction` against the
// production build: a wrong definition, “wrong” with its reason, the correction, the question asked
// again and the new version cited; teaching a term; an analyst's proposal and feedback, and what the
// reviewer sees; then a right answer kept as an example, approved, and used for a similar question.
// Every state is shot in both languages at phone and desktop size. The agent runs in
// this process on a scripted model; no provider is called. Needs the test PostgreSQL and, once,
// `bunx playwright-core install --only-shell chromium`.
import { mkdirSync, rmSync } from 'node:fs';
import { createFakeAdapter, type FakeTurn } from '@datapilot/ai/testing';
import { createApi } from '@datapilot/api';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import {
  createDataSource as connectDataSource,
  createAnalyst,
  createKnowledge,
  createLogger,
  createOrganization,
  createWorkspace,
  DEFAULT_RUN_LIMITS,
  deprecateKnowledge,
  executeRun,
  loadActor,
  proposeKnowledge,
  requestSync,
  runSync,
  setAllowedTables,
  startConversation,
} from '@datapilot/core';
import {
  allowedTables,
  knowledgeItems,
  organizationMembers,
  schemaSnapshots,
  workspaceMembers,
} from '@datapilot/db';
import { createDataSource, createTestDatabase } from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import { type Browser, chromium, type Page } from 'playwright-core';
import { createAuth } from '../../../api/src/auth/index.ts';
import { MESSAGES } from '../features/answer/messages';
import { en } from '../i18n/en';
import { th } from '../i18n/th';
import { dataDeps } from './data-deps';
import { flowKit, SIZES, whileHeld } from './flow-kit';

const root = new URL('../../', import.meta.url).pathname;
const shots = process.env.SHOTS_DIR ?? `${root}../../.local/screenshots/30-example`;
const WEB_PORT = 6200 + Math.floor(Math.random() * 500);
const WEB = `http://localhost:${WEB_PORT}`;
const PASSWORD = 'correct-horse-battery';
const words = en.conversations.used;
const feedback = en.conversations.feedback;
const k = en.knowledge;

const { problems, shoot, switchLanguage, person, taken } = flowKit(shots);
rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });

const database = await createTestDatabase();
const { db } = database;
const auth = createAuth({
  db,
  secret: 'a-secret-that-is-only-for-tests-0123456789',
  appUrl: WEB,
  trustedProxies: ['127.0.0.1'],
});
const customer = await createPostgresFixture();
await customer.admin.query(`
  delete from shop.orders;
  insert into shop.orders (id, customer_id, total, placed)
  select n, 1 + n % 2, 800 + (n * 137) % 900, date '2026-07-01' + (n % 170)
  from generate_series(1, 200) as n;
  analyze;
`);
const data = dataDeps(database, { allow: ['127.0.0.1/32'] }).data;

// The worker: each question takes the next script.
type Model = ReturnType<typeof createFakeAdapter>;
/** A script may name what a tool returned, so it is made with the model that reads it. */
const scripts: (FakeTurn[] | ((model: () => Model) => FakeTurn[]))[] = [];

async function work(runId: string) {
  const script = scripts.shift() ?? [];
  const model: Model = createFakeAdapter(
    typeof script === 'function' ? script(() => model) : script,
  );
  await executeRun(
    {
      db,
      announcer: { publish: async () => {}, subscribe: async () => () => {}, close: () => {} },
      logger: createLogger({ write: () => {} }),
      models: async () => ({
        adapter: model.adapter,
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
const press = (page: Page, name: string) => button(page, name).last().click();
const field = (page: Page, label: string) => page.getByLabel(label, { exact: true });

async function signIn(page: Page, email: string) {
  await page.goto('/sign-in');
  await page.getByLabel(en.auth.email).fill(email);
  await page.getByLabel(en.auth.password).fill(PASSWORD);
  await button(page, en.auth.signIn).click();
  await page.waitForURL((url) => url.pathname !== '/sign-in');
}

const call = (tool: string, input: unknown): FakeTurn => ({ steps: [{ tool, input }] });
/** A run that reads these items, and says this with the versions it read. */
const uses = (said: string, ...used: { id: string; versionId: string }[]): FakeTurn[] => [
  call('get_knowledge', { itemIds: used.map((each) => each.id) }),
  call('answer', {
    program: [
      `root = Stack([said${used.map((_, at) => `, k${at}`).join('')}])`,
      `said = Text("${said}")`,
      ...used.map((each, at) => `k${at} = KnowledgeCard("${each.versionId}")`),
    ].join('\n'),
  }),
];
/** A run that used no definition and says what it cannot tell. */
const plain = (said: string): FakeTurn[] => [call('answer', { limit: said })];

let browser: Browser | undefined;
try {
  const ownerId = await account('Wan Admin', 'wan@test.local');
  const analystId = await account('Ann Analyst', 'ann@test.local');
  const { id: organizationId } = await createOrganization(db, ownerId, {
    name: 'Siam Post Analytics',
  });
  const owner = await loadActor(db, ownerId, organizationId);
  const { id: workspaceId } = await createWorkspace(db, owner, { name: 'ฝ่ายขาย' });
  const [member] = await db
    .insert(organizationMembers)
    .values({ organizationId, userId: analystId, role: 'member' })
    .returning();
  if (!member) throw new Error('no member');
  await db
    .insert(workspaceMembers)
    .values({ organizationId, workspaceId, memberId: member.id, role: 'analyst' });
  const analystActor = await loadActor(db, analystId, organizationId);

  const define = (title: string, body: string, scope: 'workspace' | 'organization' = 'workspace') =>
    createKnowledge(data, owner, scope === 'workspace' ? workspaceId : undefined, {
      type: 'term',
      title,
      body,
      save: 'approve',
    });
  const netSales = await define('ยอดขายสุทธิ', 'ยอดขายก่อนหักเงินคืน');
  const basket = await define('ตะกร้าสินค้า', 'สินค้าทั้งหมดในคำสั่งซื้อหนึ่งรายการ');
  const wide = await define('ลูกค้า', 'ผู้ที่เคยสั่งซื้ออย่างน้อยหนึ่งครั้ง', 'organization');

  /** A finished conversation of this person. */
  async function asked(actor: typeof owner, question: string, turns: (typeof scripts)[number]) {
    const made = await startConversation(
      { db, enqueue: async () => {} },
      actor,
      workspaceId,
      question,
    );
    scripts.push(turns);
    await work(made.run.id);
    return {
      path: `/o/${organizationId}/w/${workspaceId}/conversations/${made.conversation.id}`,
      runId: made.run.id,
    };
  }

  const mine = await asked(
    owner,
    'ยอดขายสุทธิเดือนนี้เป็นเท่าไร',
    uses('ยอดขายสุทธิเดือนนี้สูงกว่าเดือนก่อน', netSales),
  );

  browser = await chromium.launch();
  await web.stdout.getReader().read(); // "web listening on …"
  const options = {
    baseURL: WEB,
    viewport: SIZES.desktop,
    locale: 'en-US',
    reducedMotion: 'reduce' as const,
  };
  /** The box at the bottom stays on screen, which in a picture of the whole page hides a state. */
  async function open() {
    const context = await (browser as Browser).newContext(options);
    await context.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style');
        style.textContent = 'main .sticky.bottom-0 { position: static }';
        document.head.append(style);
      });
    });
    return person(context);
  }
  const admin = await open();
  const analyst = await open();
  await signIn(admin, 'wan@test.local');
  await signIn(analyst, 'ann@test.local');

  // What could not be read, with a way to try again.
  const used = '**/runs/*/knowledge';
  await admin.route(used, (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'INTERNAL' } } }),
  );
  await admin.goto(mine.path);
  await button(admin, en.app.retry).waitFor();
  await shoot(admin, '01-load-failed');
  await admin.unroute(used);
  await button(admin, en.app.retry).click();

  // A wrong definition, seen under the answer.
  await see(admin, words.title);
  await see(admin, 'Approved by Wan Admin');
  await shoot(admin, '02-answer-with-definition');
  await press(admin, feedback.wrong);
  await see(admin, feedback.shared);
  // Both answers to “Was this right?” stay on one row on a phone.
  await admin.setViewportSize(SIZES.phone);
  const [yes, no] = await Promise.all(
    [feedback.right, feedback.wrong].map((name) => button(admin, name).boundingBox()),
  );
  if (yes?.y !== no?.y) throw new Error('Flow failed: Right and Wrong are on two rows');
  await admin.setViewportSize(SIZES.desktop);
  await press(admin, feedback.reasons.definition);
  await field(admin, feedback.note).fill('ต้องหักเงินคืนออกก่อน');
  await shoot(admin, '03-feedback-why');

  // “The wrong definition” leads to correcting it.
  await press(admin, feedback.send);
  await field(admin, k.body).waitFor();
  await see(admin, words.evidenceHint);
  await shoot(admin, '04-correcting');
  await field(admin, k.body).fill('ยอดขายหลังหักเงินคืน ก่อนภาษี');
  await whileHeld(
    admin,
    '**/knowledge/*/versions',
    'POST',
    () => press(admin, k.saveApprove),
    () => shoot(admin, '05-saving'),
  );
  await see(admin, words.approved);
  await see(admin, words.changed);
  await shoot(admin, '06-corrected');

  // Asked again, the answer cites the new version.
  const [item] = await db.select().from(knowledgeItems).where(eq(knowledgeItems.id, netSales.id));
  const versionId = item?.approvedVersionId as string;
  if (versionId === netSales.versionId) throw new Error('Flow failed: no new version');
  scripts.push(uses('ยอดขายสุทธิหลังหักเงินคืนแล้ว', { id: netSales.id, versionId }));
  await press(admin, words.askNew);
  await see(admin, 'ยอดขายสุทธิหลังหักเงินคืนแล้ว');
  const last = admin.locator('main ol > li').last();
  await last.getByText(MESSAGES.en.knowledge, { exact: true }).waitFor();
  await last.getByRole('link', { name: 'ยอดขายสุทธิ' }).waitFor();
  if (await last.getByText(words.changed).count()) {
    throw new Error('Flow failed: the new answer cites the old version');
  }
  await shoot(admin, '07-asked-again');

  // No definition was used: teach one.
  const none = await asked(owner, 'ลูกค้าประจำมีกี่คน', plain('ยังไม่มีคำนิยามของลูกค้าประจำ'));
  await admin.goto(none.path);
  await see(admin, words.none);
  await shoot(admin, '08-no-definition');
  await press(admin, words.teach);
  await field(admin, k.name).fill('ลูกค้าประจำ');
  await field(admin, k.body).fill('ลูกค้าที่สั่งซื้อตั้งแต่สองครั้งขึ้นไป');
  await shoot(admin, '09-teaching');
  await press(admin, k.saveApprove);
  await see(admin, words.approved);
  await shoot(admin, '10-taught');

  // An analyst sends a correction, and says the answer was wrong.
  const theirs = await asked(analystActor, 'ตะกร้าเฉลี่ยมีสินค้ากี่ชิ้น', uses('โดยเฉลี่ยสามชิ้น', basket, wide));
  await proposeKnowledge(
    data,
    analystActor,
    workspaceId,
    {
      type: 'term',
      title: 'จำนวนสินค้าต่อตะกร้า',
      body: 'จำนวนสินค้าในคำสั่งซื้อ เฉลี่ยจากทุกคำสั่งซื้อ',
      confidence: 'medium',
      reason: 'คำถามใช้คำนี้แต่ยังไม่มีคำนิยาม',
    },
    { agentRunId: theirs.runId },
  );
  await analyst.goto(theirs.path);
  await see(analyst, words.organizationOnly);
  await see(analyst, k.review.waits);
  await shoot(analyst, '11-analyst-answer-with-proposal');
  await press(analyst, words.correct);
  await field(analyst, k.body).fill('สินค้าทั้งหมดในคำสั่งซื้อ ไม่นับรายการที่ยกเลิก');
  await shoot(analyst, '12-analyst-correcting');
  await press(analyst, k.submit);
  await see(analyst, words.sent);
  await shoot(analyst, '13-analyst-sent');
  // A second change of the same item waits behind the first, and says so on opening.
  await press(analyst, words.correct);
  await see(analyst, k.pendingOpen);
  await shoot(analyst, '14-a-change-already-waits');
  await button(analyst, en.app.cancel).click();
  const wrong = async () => {
    await press(analyst, feedback.wrong);
    await press(analyst, feedback.reasons.table_filter);
    await field(analyst, feedback.note).fill('รายการที่ยกเลิกยังถูกนับอยู่');
    await press(analyst, feedback.send);
    await see(analyst, feedback.saved);
  };
  await wrong();
  await shoot(analyst, '15-feedback-saved');
  await press(analyst, feedback.right);
  await button(analyst, feedback.right).and(analyst.locator('[aria-pressed="true"]')).waitFor();
  await shoot(analyst, '16-feedback-changed');
  await wrong();

  // The reviewer: one line under the answer, the queue, then the feedback beside it.
  const own = await asked(owner, 'ยอดต่อคำสั่งซื้อเท่าไร', plain('ประมาณ 900 บาท'));
  await proposeKnowledge(
    data,
    owner,
    workspaceId,
    { type: 'term', title: 'มูลค่าคำสั่งซื้อ', body: 'ยอดรวมของคำสั่งซื้อหนึ่งรายการ', confidence: 'high' },
    { agentRunId: own.runId },
  );
  await admin.goto(own.path);
  await see(admin, 'มูลค่าคำสั่งซื้อ');
  await shoot(admin, '17-proposal-to-review');
  await admin.getByRole('link', { name: words.review }).click();
  await admin.getByText('มูลค่าคำสั่งซื้อ', { exact: true }).first().click();
  await see(admin, 'ยอดรวมของคำสั่งซื้อหนึ่งรายการ');
  await press(admin, k.review.approve);
  await admin.goto(own.path);
  await see(admin, k.states.approved);
  await shoot(admin, '18-proposal-approved');

  const queue = `/o/${organizationId}/w/${workspaceId}/knowledge/review`;
  await admin.goto(queue);
  await see(admin, k.feedback.title);
  await see(admin, 'รายการที่ยกเลิกยังถูกนับอยู่');
  await shoot(admin, '19-review-queue-with-feedback');
  await admin.getByRole('link', { name: k.feedback.write }).first().click();
  await see(admin, k.feedback.context);
  await see(admin, 'รายการที่ยกเลิกยังถูกนับอยู่');
  await shoot(admin, '20-new-from-feedback');

  // Done with it: closed for every approver, and still readable.
  await admin.goto(queue);
  await admin.getByRole('button', { name: k.feedback.done }).first().click();
  await admin.locator('summary', { hasText: k.feedback.closed.split(' (')[0] }).click();
  await see(admin, 'รายการที่ยกเลิกยังถูกนับอยู่');
  await shoot(admin, '40-feedback-closed');

  // Another person's change of the same definition already waits.
  const second = await asked(owner, 'ตะกร้าหนึ่งมีอะไรบ้าง', uses('ทุกอย่างในคำสั่งซื้อ', basket));
  await admin.goto(second.path);
  await press(admin, words.correct);
  await field(admin, k.body).fill('Everything in one order, returns left out.');
  await press(admin, k.saveApprove);
  await see(admin, en.errors.KNOWLEDGE_PENDING);
  await shoot(admin, '21-pending-by-another');

  // Closed to the reader since: the definition speaks of a table that is not allowed now.
  const source = await createDataSource(db, { organizationId, workspaceId, name: 'Shop' });
  const columns = { organizationId, workspaceId, dataSourceId: source.id };
  await db.insert(schemaSnapshots).values({
    ...columns,
    difference: {},
    objects: [
      {
        schema: 'shop',
        name: 'orders',
        kind: 'table',
        comment: null,
        rowEstimate: null,
        columns: [{ name: 'id', dataType: 'text', nullable: false, comment: null }],
        primaryKey: ['id'],
        foreignKeys: [],
      },
    ],
  });
  await db
    .insert(allowedTables)
    .values({ ...columns, schema: 'shop', name: 'orders', kind: 'table' });
  const order = await createKnowledge(data, owner, workspaceId, {
    type: 'term',
    title: 'Order',
    body: 'การซื้อหนึ่งครั้ง',
    dataSourceId: source.id,
    references: [{ schema: 'shop', table: 'orders' }],
    save: 'approve',
  });
  const closed = await asked(owner, 'มีคำสั่งซื้อกี่รายการ', uses('หลายรายการ', order));
  await db.delete(allowedTables).where(eq(allowedTables.dataSourceId, source.id));
  await admin.goto(closed.path);
  await see(admin, words.unseen);
  await shoot(admin, '22-closed-since');

  // Since the answer: a definition that is no longer true.
  await deprecateKnowledge(db, owner, workspaceId, basket.id);
  await analyst.goto(theirs.path);
  await see(analyst, words.deprecated);
  await shoot(analyst, '23-deprecated-since');

  // A right answer kept as an example, approved, and used for a similar question.
  const reader = await customer.reader();
  const shop = await connectDataSource(data, owner, workspaceId, {
    name: 'ร้านค้า',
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
  await requestSync(
    data,
    {
      enqueue: async (id) => {
        syncId = id;
      },
    },
    owner,
    workspaceId,
    shop.id,
  );
  await runSync(data, syncId, { lastAttempt: true });
  await setAllowedTables(db, owner, workspaceId, shop.id, [{ schema: 'shop', name: 'orders' }]);

  /** An input read when the model “writes” it, so that it can name what a tool returned. */
  const later = (make: () => unknown) => ({ toJSON: make });
  const resultIds = (model: Model) =>
    (model.calls.at(-1)?.messages ?? []).flatMap((message) => {
      const found = /"resultId":"([^"]+)"/.exec(String(message.content))?.[1];
      return message.role === 'tool' && found ? [found] : [];
    });
  const run = (sql: string) => call('execute_query', { dataSourceId: shop.id, sql });
  const MONTHLY =
    "select date_trunc('month', placed)::date as month, sum(total) as total\nfrom shop.orders\nwhere placed >= '2026-07-01'\ngroup by 1\norder by 1";
  const QUESTION = 'ยอดขายรายเดือนเป็นเท่าไร';
  const example = en.conversations.example;
  const twoQueries = (model: () => Model): FakeTurn[] => [
    run(MONTHLY),
    run('select count(*) as orders from shop.orders'),
    call(
      'answer',
      later(() => {
        const [monthly, count] = resultIds(model());
        return {
          program: [
            'root = Stack([a, b])',
            `a = DataTable("${monthly}", null, "ยอดขายรายเดือน")`,
            `b = DataTable("${count}", null, "จำนวนคำสั่งซื้อ")`,
          ].join('\n'),
        };
      }),
    ),
  ];
  const keep = async (page: Page) => {
    await press(page, feedback.right);
    await press(page, example.title);
    await field(page, k.sql).waitFor();
  };

  const right = await asked(analystActor, QUESTION, twoQueries);
  await analyst.goto(right.path);
  await press(analyst, feedback.right);
  await field(analyst, example.which).waitFor();
  await shoot(analyst, '30-right-offers-to-keep');
  await press(analyst, example.title);
  await field(analyst, k.sql).waitFor();
  await see(analyst, example.literals);
  await shoot(analyst, '31-keeping-as-analyst');
  await press(analyst, k.submit);
  await see(analyst, example.sent);
  await analyst.reload();
  await see(analyst, example.sent);
  if (await button(analyst, example.title).count()) {
    throw new Error('Flow failed: the step came back for a kept answer');
  }
  await shoot(analyst, '32-sent-for-review');

  await admin.goto(queue);
  await admin.getByText(QUESTION, { exact: true }).first().click();
  await see(admin, 'from shop.orders');
  await shoot(admin, '33-example-to-approve');
  await press(admin, k.review.approve);
  const kept = async () =>
    (await db.select().from(knowledgeItems).where(eq(knowledgeItems.type, 'query')))[0];
  for (let tries = 0; !(await kept())?.approvedVersionId; tries++) {
    if (tries > 100) throw new Error('Flow failed: the example was not approved');
    await Bun.sleep(100);
  }
  const stored = await kept();
  await analyst.reload();
  await see(analyst, example.kept);
  await shoot(analyst, '34-kept');

  // The same question of another person: the title is taken.
  const same = await asked(owner, QUESTION, twoQueries);
  await admin.goto(same.path);
  await keep(admin);
  await shoot(admin, '35-keeping-as-approver');
  await press(admin, k.saveApprove);
  await see(admin, k.conflict.title);
  await shoot(admin, '36-title-exists');

  const similar = await asked(analystActor, 'ยอดขายรายเดือนของปีนี้เป็นเท่าไร', (model: () => Model) => [
    call('search_knowledge', { query: 'ยอดขายรายเดือน' }),
    call('get_knowledge', { itemIds: [stored?.id] }),
    run(MONTHLY.replace('2026-07-01', '2026-01-01')),
    call(
      'answer',
      later(() => ({
        program: [
          'root = Stack([used, rows])',
          `used = KnowledgeCard("${stored?.approvedVersionId}")`,
          `rows = DataTable("${resultIds(model()).at(-1)}", null, "ยอดขายรายเดือนของปีนี้")`,
        ].join('\n'),
      })),
    ),
  ]);
  await analyst.goto(similar.path);
  await see(analyst, words.title);
  await analyst.getByRole('link', { name: QUESTION }).first().waitFor();
  await shoot(analyst, '37-similar-question-uses-it');

  // A form opened by a Thai reader writes what it is based on in Thai.
  await switchLanguage(admin, 'th');
  await admin.goto(mine.path);
  await press(admin, th.conversations.used.correct);
  await field(admin, th.knowledge.body).waitFor();
  const basis = await field(admin, th.conversations.used.evidence).inputValue();
  if (!basis.startsWith('คำถาม: ') || !basis.includes('\nคำตอบ: ')) {
    throw new Error(`Flow failed: what it is based on is not in Thai: ${basis}`);
  }
  for (const [size, viewport] of Object.entries(SIZES)) {
    await admin.setViewportSize(viewport);
    await admin.screenshot({
      path: `${shots}/38-correcting-opened-in-thai.th.${size}.png`,
      fullPage: true,
      animations: 'disabled',
    });
  }

  if (problems.length) throw new Error(`Flow failed:\n${[...new Set(problems)].join('\n')}`);
  console.log(`flow passed, ${taken()} screenshots in ${shots}`);
} catch (error) {
  const pages = browser?.contexts().flatMap((context) => context.pages()) ?? [];
  for (const [index, page] of pages.entries()) {
    await page.screenshot({ path: `${shots}/failure-${index}.png`, fullPage: true });
  }
  throw error;
} finally {
  await browser?.close();
  web.kill();
  await customer.drop();
  await api.stop(true);
  await database.drop();
}
