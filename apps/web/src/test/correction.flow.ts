// Correcting a definition from an answer, in a browser, run by `bun run flow:correction` against the
// production build: a wrong definition, “wrong” with its reason, the correction, the question asked
// again and the new version cited; teaching a term; an analyst's proposal and feedback, and what the
// reviewer sees. Every state is shot in both languages at phone and desktop size. The agent runs in
// this process on a scripted model; no provider is called. Needs the test PostgreSQL and, once,
// `bunx playwright-core install --only-shell chromium`.
import { mkdirSync, rmSync } from 'node:fs';
import { createFakeAdapter, type FakeTurn } from '@datapilot/ai/testing';
import { createApi } from '@datapilot/api';
import {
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
import { dataDeps } from './data-deps';
import { flowKit, SIZES, whileHeld } from './flow-kit';

const root = new URL('../../', import.meta.url).pathname;
const shots = process.env.SHOTS_DIR ?? `${root}../../.local/screenshots/23-correct-a-definition`;
const WEB_PORT = 6200 + Math.floor(Math.random() * 500);
const WEB = `http://localhost:${WEB_PORT}`;
const PASSWORD = 'correct-horse-battery';
const words = en.conversations.used;
const feedback = en.conversations.feedback;
const k = en.knowledge;

const { problems, shoot, person, taken } = flowKit(shots);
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
const data = dataDeps(database).data;

// The worker: each question takes the next script.
const scripts: FakeTurn[][] = [];

async function work(runId: string) {
  const model = createFakeAdapter(scripts.shift() ?? []);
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
  ...dataDeps(database),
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
  const netSales = await define('Net sales', 'ยอดขายก่อนหักเงินคืน');
  const basket = await define('Basket', 'สินค้าทั้งหมดในคำสั่งซื้อเดียว');
  const wide = await define('Customer', 'ผู้ที่เคยสั่งซื้ออย่างน้อยหนึ่งครั้ง', 'organization');

  /** A finished conversation of this person. */
  async function asked(actor: typeof owner, question: string, turns: FakeTurn[]) {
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
  await field(admin, feedback.note).fill('ต้องหักเงินคืนออกก่อน');
  await shoot(admin, '03-feedback-why');

  // “The wrong definition” leads to correcting it.
  await press(admin, feedback.reasons.definition);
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
  await last.getByRole('link', { name: 'Net sales' }).waitFor();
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
  await field(admin, k.name).fill('Repeat customer');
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
      title: 'Average basket',
      body: 'Items in an order, averaged over orders.',
      confidence: 'medium',
      reason: 'The question used these words with no definition.',
    },
    { agentRunId: theirs.runId },
  );
  await analyst.goto(theirs.path);
  await see(analyst, words.organizationOnly);
  await see(analyst, k.review.waits);
  await shoot(analyst, '11-analyst-answer-with-proposal');
  await press(analyst, words.correct);
  await field(analyst, k.body).fill('Everything in one order, cancelled lines left out.');
  await shoot(analyst, '12-analyst-correcting');
  await press(analyst, k.submit);
  await see(analyst, words.sent);
  await shoot(analyst, '13-analyst-sent');
  // A second change of the same item waits behind the first.
  await press(analyst, feedback.wrong);
  await field(analyst, feedback.note).fill('รายการที่ยกเลิกยังถูกนับอยู่');
  await press(analyst, feedback.reasons.table_filter);
  await see(analyst, feedback.saved);
  await shoot(analyst, '14-feedback-saved');
  await press(analyst, feedback.right);
  await button(analyst, feedback.right).and(analyst.locator('[aria-pressed="true"]')).waitFor();
  await shoot(analyst, '15-feedback-changed');
  await press(analyst, feedback.wrong);
  await field(analyst, feedback.note).fill('รายการที่ยกเลิกยังถูกนับอยู่');
  await press(analyst, feedback.reasons.table_filter);
  await see(analyst, feedback.saved);

  // The reviewer: the proposal under the answer, then the feedback beside the queue.
  const own = await asked(owner, 'ยอดต่อคำสั่งซื้อเท่าไร', plain('ประมาณ 900 บาท'));
  await proposeKnowledge(
    data,
    owner,
    workspaceId,
    { type: 'term', title: 'Order value', body: 'The total of one order.', confidence: 'high' },
    { agentRunId: own.runId },
  );
  await admin.goto(own.path);
  await see(admin, words.proposals);
  await shoot(admin, '16-proposal-to-review');
  await press(admin, k.review.approve);
  await see(admin, k.states.approved);
  await shoot(admin, '17-proposal-approved');

  const queue = `/o/${organizationId}/w/${workspaceId}/knowledge/review`;
  await admin.goto(queue);
  await see(admin, k.feedback.title);
  await see(admin, 'รายการที่ยกเลิกยังถูกนับอยู่');
  await shoot(admin, '18-review-queue-with-feedback');
  await admin.getByRole('link', { name: k.feedback.write }).first().click();
  await see(admin, k.feedback.context);
  await see(admin, 'รายการที่ยกเลิกยังถูกนับอยู่');
  await shoot(admin, '19-new-from-feedback');

  // Done with it: closed for every approver, and still readable.
  await admin.goto(queue);
  await admin.getByRole('button', { name: k.feedback.done }).first().click();
  await admin.locator('summary', { hasText: k.feedback.closed.split(' (')[0] }).click();
  await see(admin, 'รายการที่ยกเลิกยังถูกนับอยู่');
  await shoot(admin, '23-feedback-closed');

  // Another person's change of the same definition already waits.
  const second = await asked(owner, 'ตะกร้าหนึ่งมีอะไรบ้าง', uses('ทุกอย่างในคำสั่งซื้อ', basket));
  await admin.goto(second.path);
  await press(admin, words.correct);
  await field(admin, k.body).fill('Everything in one order, returns left out.');
  await press(admin, k.saveApprove);
  await see(admin, en.errors.KNOWLEDGE_PENDING);
  await shoot(admin, '20-pending-by-another');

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
    body: 'One purchase.',
    dataSourceId: source.id,
    references: [{ schema: 'shop', table: 'orders' }],
    save: 'approve',
  });
  const closed = await asked(owner, 'มีคำสั่งซื้อกี่รายการ', uses('หลายรายการ', order));
  await db.delete(allowedTables).where(eq(allowedTables.dataSourceId, source.id));
  await admin.goto(closed.path);
  await see(admin, words.unseen);
  await shoot(admin, '21-closed-since');

  // Since the answer: a definition that is no longer true.
  await deprecateKnowledge(db, owner, workspaceId, basket.id);
  await analyst.goto(theirs.path);
  await see(analyst, words.deprecated);
  await shoot(analyst, '22-deprecated-since');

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
  await api.stop(true);
  await database.drop();
}
