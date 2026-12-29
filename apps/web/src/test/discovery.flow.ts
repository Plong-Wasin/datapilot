// Discovery and conflicts in a browser, run by `bun run flow:discovery` against the production
// build, with a scripted model. Every state is shot in both languages at phone and desktop size.
// Needs the test PostgreSQL and, once, `bunx playwright-core install --only-shell chromium`.
import { mkdirSync, rmSync } from 'node:fs';
import { createFakeAdapter, type FakeTurn } from '@datapilot/ai/testing';
import { createApi } from '@datapilot/api';
import {
  createKnowledge,
  createLogger,
  createOrganization,
  createWorkspace,
  type DiscoveryDeps,
  loadActor,
  modelsForRun,
  runDiscovery,
  setModelChoice,
} from '@datapilot/core';
import {
  allowedTables,
  organizationMembers,
  schemaSnapshots,
  workspaceMembers,
} from '@datapilot/db';
import { createDataSource, createTestDatabase } from '@datapilot/db/testing';
import { type Browser, chromium, type Page } from 'playwright-core';
import { createAuth } from '../../../api/src/auth/index.ts';
import { fill } from '../i18n';
import { en } from '../i18n/en';
import { dataDeps } from './data-deps';
import { flowKit, SIZES } from './flow-kit';

const root = new URL('../../', import.meta.url).pathname;
const shots = process.env.SHOTS_DIR ?? `${root}../../.local/screenshots/26-discovery-ui`;
const WEB_PORT = 6100 + Math.floor(Math.random() * 500);
const WEB = `http://localhost:${WEB_PORT}`;
const PASSWORD = 'correct-horse-battery';
const words = en.knowledge;
const d = words.discovery;
const c = words.disagreements;

const { problems, shoot, person, taken } = flowKit(shots);
rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });

const database = await createTestDatabase();
const auth = createAuth({
  db: database.db,
  secret: 'a-secret-that-is-only-for-tests-0123456789',
  appUrl: WEB,
  trustedProxies: ['127.0.0.1'],
});
const data = dataDeps(database);
const { db } = database;
const { keyring, network } = data.data;
/** Offered so that a model can be chosen. Nothing is ever sent to it. */
const platform = { ollama: { baseUrl: 'http://127.0.0.1:9' } };
const models = { db, keyring, network, platform };

/** The scripted model: a step of the flow adds the turn that its discovery plays. */
const turns: FakeTurn[] = [];
const fake = createFakeAdapter(turns);
const limits = { heartbeatMs: 300, maxTables: 200 };
const worker: DiscoveryDeps = {
  ...data.data,
  discoveryLimits: limits,
  models: async (actor, workspaceId) => {
    await modelsForRun(models, actor, workspaceId, 'discovery');
    return { adapter: fake.adapter, used: () => ({ provider: 'ollama', model: 'scripted' }) };
  },
};
const running: Promise<unknown>[] = [];
/** Held back to show a discovery that waits for its worker. */
let workerAway = false;
const api = createApi({
  logger: createLogger({ write: () => {} }),
  checkDatabase: database.ping,
  checkRedis: async () => {},
  ...data,
  models,
  discoveryQueue: {
    enqueue: async (id) => {
      if (!workerAway) running.push(runDiscovery(worker, id));
    },
  },
  db,
  auth,
  appUrl: WEB,
  behindProxy: true,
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
const link = (page: Page, name: string) =>
  page.locator('main').getByRole('link', { name, exact: true });
const press = (page: Page, name: string) => button(page, name).first().click();
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true }).waitFor();

async function signIn(page: Page, email: string) {
  await page.goto('/sign-in');
  await page.getByLabel(en.auth.email).fill(email);
  await page.getByLabel(en.auth.password).fill(PASSWORD);
  await button(page, en.auth.signIn).click();
  await page.waitForURL((url) => url.pathname !== '/sign-in');
}

const reply = (value: unknown, delayMs = 0): FakeTurn => ({
  steps: [...(delayMs ? [{ delayMs }] : []), { text: JSON.stringify(value) }],
});
const ANSWER = {
  tables: [{ schema: 'shop', name: 'orders', description: 'หนึ่งแถวต่อหนึ่งคำสั่งซื้อ' }],
  terms: [{ title: 'ยอดคำสั่งซื้อ', description: 'มูลค่าของการขายหนึ่งครั้ง', tables: ['shop.orders'] }],
};

let browser: Browser | undefined;
try {
  const ownerId = await account('Ada Owner', 'ada@test.local');
  const { id: organizationId } = await createOrganization(db, ownerId, {
    name: 'Siam Post Analytics',
  });
  const actor = await loadActor(db, ownerId, organizationId);
  const { id: workspaceId } = await createWorkspace(db, actor, { name: 'ฝ่ายขาย' });
  async function join(name: string, email: string, role: 'admin' | 'analyst' | 'viewer') {
    const userId = await account(name, email);
    const [member] = await db
      .insert(organizationMembers)
      .values({ organizationId, userId, role: 'member' })
      .returning();
    if (!member) throw new Error('no member');
    await db
      .insert(workspaceMembers)
      .values({ organizationId, workspaceId, memberId: member.id, role });
  }
  await join('Wan Admin', 'wan@test.local', 'admin');
  await join('Ann Analyst', 'ann@test.local', 'analyst');
  await join('Vic Viewer', 'vic@test.local', 'viewer');

  browser = await chromium.launch();
  await web.stdout.getReader().read(); // "web listening on …"
  const options = {
    baseURL: WEB,
    viewport: SIZES.desktop,
    locale: 'en-US',
    reducedMotion: 'reduce' as const,
  };
  const manager = await person(await browser.newContext(options));
  const analyst = await person(await browser.newContext(options));
  const viewer = await person(await browser.newContext(options));
  const owner = await person(await browser.newContext(options));
  await signIn(manager, 'wan@test.local');
  await signIn(analyst, 'ann@test.local');
  await signIn(viewer, 'vic@test.local');
  await signIn(owner, 'ada@test.local');
  const base = `/o/${organizationId}/w/${workspaceId}/knowledge`;
  const discovery = `${base}/discovery`;

  await analyst.goto(discovery);
  await see(analyst, d.noSource);
  await shoot(analyst, '01-no-data-source');

  // A synced data source, written directly: no customer database is read here.
  const source = await createDataSource(db, { organizationId, workspaceId, name: 'Shop' });
  const columns = { organizationId, workspaceId, dataSourceId: source.id };
  const table = (name: string, names: string[]) => ({
    schema: 'shop',
    name,
    kind: 'table' as const,
    comment: null,
    rowEstimate: null,
    columns: names.map((column) => ({
      name: column,
      dataType: 'int',
      nullable: true,
      comment: null,
    })),
    primaryKey: ['id'],
    foreignKeys: [],
  });
  await db.insert(schemaSnapshots).values({
    ...columns,
    objects: [table('orders', ['id', 'customer_id', 'total']), table('customers', ['id'])],
    difference: {},
    createdAt: new Date(),
  });

  await analyst.reload();
  await see(analyst, d.askAdmin);
  await shoot(analyst, '02-nothing-allowed-analyst');
  await manager.goto(discovery);
  await see(manager, d.nothingAllowed);
  await shoot(manager, '03-nothing-allowed-admin');
  await db.insert(allowedTables).values(
    ['orders', 'customers'].map((name) => ({
      ...columns,
      schema: 'shop',
      name,
      kind: 'table' as const,
    })),
  );
  await manager.reload();
  await see(manager, d.noModel);
  await shoot(manager, '04-no-model');
  await setModelChoice(models, actor, {}, [
    { connection: { platform: 'ollama' }, model: 'scripted' },
  ]);

  // From the list to the search.
  await analyst.goto(base);
  await see(analyst, words.empty);
  await shoot(analyst, '05-list-empty-with-search');
  await link(analyst, d.open).click();
  await see(analyst, d.sent);
  await shoot(analyst, '06-before-start');

  workerAway = true;
  await press(analyst, d.start);
  await see(analyst, d.queued);
  await shoot(analyst, '07-queued');
  await press(analyst, d.cancel);
  await see(analyst, d.cancelled);
  workerAway = false;

  // Start, progress, cancel.
  turns.push(reply(ANSWER, 600_000));
  await press(analyst, d.start);
  await see(analyst, d.running);
  await see(analyst, fill(d.progress, { tables: '2', proposed: '0' }));
  await shoot(analyst, '08-running');
  await manager.goto(discovery);
  await see(manager, fill(d.startedBy, { name: 'Ann Analyst' }));
  await shoot(manager, '09-running-started-by-someone-else');
  await press(analyst, d.cancel);
  await see(analyst, d.cancelled);
  await shoot(analyst, '10-cancelled');

  // Start, finish, open the first proposal.
  turns.push(reply(ANSWER, 1500));
  await press(analyst, d.start);
  await see(analyst, d.running);
  await see(analyst, fill(d.proposed, { count: '3' }));
  await shoot(analyst, '11-finished');
  await link(analyst, d.review).click();
  await heading(analyst, words.review.title);
  await analyst.getByRole('heading', { level: 2 }).first().waitFor();
  await see(analyst, words.review.evidence);
  await shoot(analyst, '12-first-proposal');

  await analyst.goto(discovery);
  turns.push(reply(ANSWER));
  await press(analyst, d.start);
  await see(analyst, d.nothingNew);
  await shoot(analyst, '13-nothing-new');

  turns.push({ steps: [{ fail: 'rate_limited' }] });
  await press(analyst, d.start);
  await see(analyst, d.failed);
  await shoot(analyst, '14-failed');

  limits.maxTables = 1;
  turns.push(reply(ANSWER));
  await press(analyst, d.start);
  await see(analyst, d.limits.tables);
  await shoot(analyst, '15-stopped-at-limit');

  await viewer.goto(discovery);
  await see(viewer, en.errors.noPermissionTitle);
  await shoot(viewer, '16-viewer-discovery');

  // Two metrics of one name that disagree, and a term that replaces the organization's.
  async function write(
    who: string,
    workspace: string | undefined,
    content: Partial<Parameters<typeof createKnowledge>[3]> & { title: string },
  ) {
    const writer = await loadActor(db, who, organizationId);
    return createKnowledge(data.data, writer, workspace, {
      type: 'term',
      body: 'ยอดขายหลังหักเงินคืน ก่อนภาษี',
      details: {},
      references: [],
      evidence: {},
      save: 'approve',
      ...content,
    });
  }
  const metric = (title: string, sql: string) =>
    write(ownerId, workspaceId, {
      title,
      type: 'metric',
      dataSourceId: source.id,
      details: { sql },
    });
  const first = await metric('ยอดขายสุทธิ', 'select sum(total) from shop.orders');
  await metric('ยอดขายสุทธิ.', 'select sum(total) - 1 from shop.orders');
  const wide = await write(ownerId, undefined, { title: 'ลูกค้าที่ยังซื้ออยู่' });
  await write(ownerId, workspaceId, { title: 'ลูกค้าที่ยังซื้ออยู่' });

  await manager.goto(base);
  await see(manager, c.one);
  await shoot(manager, '17-conflicts-closed');
  await manager.locator('summary', { hasText: c.one }).click();
  await see(manager, c.reasons.metric_sql);
  await shoot(manager, '17-conflicts');
  await viewer.goto(base);
  await viewer.locator('summary', { hasText: c.one }).click();
  await see(viewer, c.reasons.metric_sql);
  await shoot(viewer, '18-conflicts-viewer');
  await viewer.goto(`${base}/${first.id}`);
  await see(viewer, c.reasons.metric_sql);
  await shoot(viewer, '19-item-in-conflict');
  await owner.goto(`/o/${organizationId}/knowledge/${wide.id}?within=${workspaceId}`);
  await see(owner, fill(c.overrides, { item: 'ลูกค้าที่ยังซื้ออยู่', other: 'ลูกค้าที่ยังซื้ออยู่' }));
  await shoot(owner, '20-item-overridden');

  await manager.goto(base);
  await manager.locator('summary', { hasText: c.one }).click();
  await press(manager, fill(c.deprecateNamed, { name: 'ยอดขายสุทธิ.' }));
  await shoot(manager, '21-settle-confirm');
  await press(manager, words.deprecateConfirm);
  await manager.getByText(c.reasons.metric_sql).waitFor({ state: 'detached' });
  await shoot(manager, '22-conflict-gone');

  // More than one data source to search.
  await createDataSource(db, { organizationId, workspaceId, name: 'คลังสินค้า' });
  await analyst.goto(discovery);
  await analyst.getByLabel(words.source, { exact: true }).waitFor();
  await shoot(analyst, '23-several-data-sources');

  await Promise.all(running);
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
