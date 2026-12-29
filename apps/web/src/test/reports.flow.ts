// The report browser flow, run by `bun run flow:reports` against the production build: an analyst
// saves an answer, downloads it, refreshes, renames and deletes the report, and a viewer reads it
// until its table is closed. Every state is shot in both languages at phone and desktop size. The
// answers are put in the database as a finished run leaves them: no model is called. Needs the test
// PostgreSQL and, once, `bunx playwright-core install --only-shell chromium`.
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createApi } from '@datapilot/api';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import {
  createDataSource,
  createLogger,
  createOrganization,
  createWorkspace,
  deleteDataSource,
  executeQuery,
  loadActor,
  requestSync,
  runSync,
  setAllowedTables,
  updateDataSource,
} from '@datapilot/core';
import { dataSources, organizationMembers, workspaceMembers } from '@datapilot/db';
import { createAgentRun, createConversation, createTestDatabase } from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import { type Browser, chromium, type Page } from 'playwright-core';
import { createAuth } from '../../../api/src/auth/index.ts';
import { MESSAGES } from '../features/answer/messages';
import { fill } from '../i18n';
import { en } from '../i18n/en';
import { dataDeps } from './data-deps';
import { flowKit, SIZES, whileHeld } from './flow-kit';

const root = new URL('../../', import.meta.url).pathname;
const shots = process.env.SHOTS_DIR ?? `${root}../../.local/screenshots/27-report-words`;
const WEB_PORT = 5000 + Math.floor(Math.random() * 500);
const WEB = `http://localhost:${WEB_PORT}`;
const PASSWORD = 'correct-horse-battery';
const words = en.reports;
/** The notice about words older than the rows. */
const OUTDATED = words.outdated;
const rowCount = (count: string) => fill(words.rows.other, { count });
const downloadTable = (count: string) => fill(words.downloadTable, { rows: rowCount(count) });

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
  from generate_series(1, 40) as n;
  analyze;
`);
const auth = createAuth({
  db,
  secret: 'a-secret-that-is-only-for-tests-0123456789',
  appUrl: WEB,
  trustedProxies: ['127.0.0.1'],
});
const data = dataDeps(database, { allow: ['127.0.0.1/32'] }).data;

const api = createApi({
  logger: createLogger({ write: () => {} }),
  checkDatabase: database.ping,
  checkRedis: async () => {},
  ...dataDeps(database, { allow: ['127.0.0.1/32'] }),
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
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { name, level: 1 }).waitFor();
const check = (condition: unknown, what: string) => {
  if (!condition) throw new Error(`Flow failed: ${what}`);
};
const notices = (page: Page) => page.getByText(OUTDATED, { exact: false }).count();

/** Refuses the requests that match while `look` sees what the screen says of it. */
async function refused(
  page: Page,
  url: string,
  method: string,
  act: () => Promise<unknown>,
  look: () => Promise<unknown>,
) {
  await page.route(url, (route) =>
    route.request().method() === method
      ? route.fulfill({ status: 500, json: { error: { code: 'INTERNAL' } } })
      : route.continue(),
  );
  await act();
  await look();
  await page.unroute(url);
}

async function theme(page: Page, value: 'dark' | 'light') {
  await page.evaluate((chosen) => localStorage.setItem('datapilot.theme', chosen), value);
  await page.reload();
}

async function signIn(page: Page, email: string) {
  await page.goto('/sign-in');
  await page.getByLabel(en.auth.email).fill(email);
  await page.getByLabel(en.auth.password).fill(PASSWORD);
  await button(page, en.auth.signIn).click();
  await page.waitForURL((url) => url.pathname !== '/sign-in');
}

let browser: Browser | undefined;
try {
  const ownerId = await account('Ada Owner', 'ada@test.local');
  const analystId = await account('Ann Analyst', 'ann@test.local');
  const viewerId = await account('Vee Viewer', 'vee@test.local');
  const orgAdminId = await account('Olan Admin', 'olan@test.local');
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
  await db
    .insert(organizationMembers)
    .values({ organizationId, userId: orgAdminId, role: 'admin' });
  const analystActor = await loadActor(db, analystId, organizationId);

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
  const queue = {
    enqueue: async (id: string) => {
      syncId = id;
    },
  };
  await requestSync(data, queue, owner, workspaceId, source.id);
  await runSync(data, syncId, { lastAttempt: true });
  const allow = (names: string[]) =>
    setAllowedTables(
      db,
      owner,
      workspaceId,
      source.id,
      names.map((name) => ({ schema: 'shop', name })),
    );
  await allow(['customers', 'orders']);

  /** A conversation whose one answer shows the rows of these statements. */
  async function answered(question: string, statements: string[], uncited: string[] = []) {
    const run = (statement: string) =>
      executeQuery(data, analystActor, workspaceId, source.id, statement);
    const executions = [];
    for (const statement of statements) executions.push(await run(statement));
    const others = [];
    for (const statement of uncited) others.push(await run(statement));
    const conversation = await createConversation(db, {
      organizationId,
      workspaceId,
      authorUserId: analystId,
      title: question,
    });
    const ids = executions.map((each) => each.resultId);
    await createAgentRun(db, conversation, {
      status: 'completed',
      question,
      answer: [
        `root = Stack([note, ${ids.map((_, at) => `t${at}`).join(', ')}])`,
        'note = Text("Customers and their latest orders.")',
        ...ids.map((id, at) => `t${at} = DataTable("${id}")`),
      ].join('\n'),
      queryExecutionIds: [...executions, ...others].map((each) => each.executionId),
    });
    return `/o/${organizationId}/w/${workspaceId}/conversations/${conversation.id}`;
  }

  const base = `/o/${organizationId}/w/${workspaceId}/reports`;
  browser = await chromium.launch();
  await web.stdout.getReader().read(); // "web listening on …"
  const options = {
    baseURL: WEB,
    viewport: SIZES.desktop,
    locale: 'en-US',
    reducedMotion: 'reduce' as const,
    acceptDownloads: true,
  };
  const analyst = await person(await browser.newContext(options));
  const viewer = await person(await browser.newContext(options));
  const orgAdmin = await person(await browser.newContext(options));
  await signIn(analyst, 'ann@test.local');
  await signIn(viewer, 'vee@test.local');
  await signIn(orgAdmin, 'olan@test.local');

  await analyst.goto(base);
  await see(analyst, words.empty);
  await shoot(analyst, '01-list-empty');
  await viewer.goto(base);
  await see(viewer, words.emptyViewer);
  await shoot(viewer, '02-list-empty-viewer');
  await orgAdmin.goto(base);
  await heading(orgAdmin, en.errors.noPermissionTitle);
  await shoot(orgAdmin, '03-no-permission');

  const chat = await answered('ลูกค้าของเรามีใครบ้าง และสั่งซื้ออะไรล่าสุด', [
    'select id, name from shop.customers order by id',
    'select id, total, placed from shop.orders order by id',
  ]);
  await analyst.goto(chat);
  await button(analyst, words.save).waitFor();
  await see(analyst, 'นครศรีธรรมราช');
  await shoot(analyst, '04-answer-actions');
  const first = downloadTable('3');
  const [file] = await Promise.all([
    analyst.waitForEvent('download'),
    button(analyst, first).click(),
  ]);
  const csv = readFileSync(await file.path(), 'utf8');
  check(csv.startsWith('\uFEFFid,name\r\n'), `the file starts ${JSON.stringify(csv.slice(0, 20))}`);

  await button(analyst, words.save).click();
  await see(analyst, words.shares);
  await shoot(analyst, '05-save-form');
  await refused(
    analyst,
    '**/reports',
    'POST',
    () => button(analyst, words.saveConfirm).click(),
    async () => {
      await see(analyst, en.errors.generic);
      await shoot(analyst, '26-save-failed');
    },
  );
  await whileHeld(
    analyst,
    '**/reports',
    'POST',
    () => button(analyst, words.saveConfirm).click(),
    async () => {
      await analyst
        .locator('main form button[type="submit"]:disabled')
        .filter({ hasText: words.saveConfirm })
        .waitFor();
      await shoot(analyst, '27-saving');
    },
  );
  await see(analyst, words.saved);
  await shoot(analyst, '06-saved');
  await whileHeld(
    analyst,
    '**/csv',
    'GET',
    async () => {
      await analyst.goto(chat);
      await button(analyst, first).click();
    },
    async () => {
      await analyst.locator('main button:disabled').filter({ hasText: first }).waitFor();
      await shoot(analyst, '28-downloading');
    },
  );
  await analyst.goto(base);
  await analyst.getByRole('link', { name: 'ลูกค้าของเรามีใครบ้าง และสั่งซื้ออะไรล่าสุด' }).click();
  await button(analyst, words.refresh).waitFor();
  const firstUrl = analyst.url();
  await viewer.goto(firstUrl);
  await see(viewer, words.askSaver);
  await see(viewer, 'นครศรีธรรมราช');
  await shoot(viewer, '29-never-refreshed-viewer');
  await theme(viewer, 'dark');
  await see(viewer, 'นครศรีธรรมราช');
  await shoot(viewer, '30-dark-report');
  await theme(viewer, 'light');
  // A Thai title under an English interface.
  await viewer.locator('main h1').waitFor();
  const wrap = await viewer.locator('main h1').evaluate((h1) => getComputedStyle(h1).textWrapStyle);
  check(wrap !== 'balance', `a Thai heading is balanced: ${wrap}`);
  await button(analyst, words.refresh).waitFor();
  await see(analyst, 'นครศรีธรรมราช');
  const reportUrl = analyst.url();
  check((await notices(analyst)) === 0, 'told of old words before any refresh');
  await shoot(analyst, '07-report-author');
  await analyst.getByText(words.sql).click();
  await see(analyst, 'order by id');
  await shoot(analyst, '08-report-sql');

  await whileHeld(
    analyst,
    '**/refresh',
    'POST',
    () => button(analyst, words.refresh).click(),
    async () => {
      await see(analyst, words.refreshing);
      await shoot(analyst, '09-refreshing');
    },
  );
  await see(analyst, 'Refreshed by Ann Analyst');
  await see(analyst, OUTDATED);
  await shoot(analyst, '10-refreshed');
  await customer.admin.query('alter table shop.orders rename column total to amount');
  await button(analyst, words.refresh).click();
  await see(analyst, en.errors.REFRESH_FAILED);
  await shoot(analyst, '11-refresh-failed');
  await customer.admin.query('alter table shop.orders rename column amount to total');

  await button(analyst, words.rename).click();
  await analyst.getByLabel(words.name).fill('');
  await shoot(analyst, '31-rename-empty');
  await analyst.getByLabel(words.name).fill('ชื่อที่บันทึกไม่ได้');
  await refused(
    analyst,
    '**/reports/*',
    'PATCH',
    () => button(analyst, en.app.save).click(),
    async () => {
      await see(analyst, en.errors.generic);
      await shoot(analyst, '32-rename-failed');
    },
  );
  await analyst.getByLabel(words.name).fill('ลูกค้าและคำสั่งซื้อล่าสุด');
  await shoot(analyst, '12-rename');
  await button(analyst, en.app.save).click();
  await heading(analyst, 'ลูกค้าและคำสั่งซื้อล่าสุด');
  await button(analyst, words.delete).click();
  const consequence = fill(words.deleteConsequence, { title: 'ลูกค้าและคำสั่งซื้อล่าสุด' });
  await see(analyst, consequence);
  await shoot(analyst, '13-delete-confirm');
  await button(analyst, en.app.cancel).click();

  await viewer.goto(base);
  await see(viewer, 'ลูกค้าและคำสั่งซื้อล่าสุด');
  await shoot(viewer, '14-list-viewer');
  await whileHeld(
    viewer,
    '**/api/**/reports/*',
    'GET',
    () => viewer.goto(reportUrl, { waitUntil: 'domcontentloaded' }),
    async () => {
      // The shell is drawn and the report is not yet.
      await see(viewer, words.back);
      await see(viewer, en.app.loading);
      await shoot(viewer, '15-loading');
    },
  );
  await see(viewer, 'นครศรีธรรมราช');
  check((await button(viewer, words.refresh).count()) === 0, 'a viewer can refresh');
  check((await notices(viewer)) === 1, 'a viewer is not told that the words are older');
  await shoot(viewer, '16-report-viewer');

  await allow(['customers']);
  await viewer.reload();
  await see(viewer, words.hidden.table_not_allowed);
  check((await viewer.locator('main table').count()) === 0, 'rows of a closed table are shown');
  await shoot(viewer, '17-hidden-table-viewer');
  await analyst.reload();
  await see(analyst, words.hidden.table_not_allowed);
  await shoot(analyst, '18-hidden-table-author');
  await viewer.goto(base);
  await see(viewer, words.badge);
  await shoot(viewer, '19-list-hidden');
  await allow(['customers', 'orders']);

  // Words about a result that the answer does not cite: hidden with that result's table.
  const spoke = await answered(
    'Who ordered the most?',
    ['select id, name from shop.customers order by id'],
    ['select id, total from shop.orders order by total desc'],
  );
  await analyst.goto(spoke);
  await button(analyst, words.save).click();
  await button(analyst, words.saveConfirm).click();
  await analyst.getByRole('link', { name: words.open }).click();
  await see(analyst, 'นครศรีธรรมราช');
  const spokenUrl = analyst.url();
  await allow(['customers']);
  await viewer.goto(spokenUrl);
  await see(viewer, words.hidden.table_not_allowed);
  check((await viewer.locator('main table').count()) === 0, 'rows are shown under closed words');
  await shoot(viewer, '25-hidden-uncited-table');
  await allow(['customers', 'orders']);

  // A result cut at the row limit, of the made-up sample.
  await customer.admin.query(`
    insert into shop.orders (id, customer_id, total, placed)
    select n, 1, 100, date '2026-07-01' from generate_series(100, 1200) as n
  `);
  await db.update(dataSources).set({ sample: true }).where(eq(dataSources.id, source.id));
  const long = await answered('Every order', ['select id, total from shop.orders order by id']);
  await analyst.goto(long);
  await button(analyst, words.save).click();
  await button(analyst, words.saveConfirm).click();
  await analyst.getByRole('link', { name: words.open }).click();
  await see(analyst, MESSAGES.en.truncated);
  await see(analyst, words.madeUp);
  await shoot(analyst, '20-truncated-sample');
  const cutLabel = fill(words.downloadCut, { rows: rowCount('1,000') });
  const [cut] = await Promise.all([
    analyst.waitForEvent('download'),
    button(analyst, cutLabel).click(),
  ]);
  check(cut.suggestedFilename() === 'Every order-first-1000-rows.csv', cut.suggestedFilename());

  // Refused while the screen still offers it.
  await allow(['customers']);
  await button(analyst, cutLabel).click();
  await see(analyst, words.downloadRefused.report);
  await shoot(analyst, '21-download-refused');
  await allow(['customers', 'orders']);
  await analyst.reload();
  await button(analyst, words.delete).click();
  await refused(
    analyst,
    '**/reports/*',
    'DELETE',
    () => button(analyst, words.deleteConfirm).click(),
    async () => {
      await see(analyst, en.errors.generic);
      await shoot(analyst, '33-delete-failed');
    },
  );
  await button(analyst, words.delete).click();
  await whileHeld(
    analyst,
    '**/reports/*',
    'DELETE',
    () => button(analyst, words.deleteConfirm).click(),
    async () => {
      await analyst.locator('main button:disabled').filter({ hasText: words.delete }).waitFor();
      await shoot(analyst, '34-deleting');
    },
  );
  await heading(analyst, words.title);
  await see(analyst, 'ลูกค้าและคำสั่งซื้อล่าสุด');
  await shoot(analyst, '22-after-delete');

  // A chart, a single number and a title far longer than a line.
  const shown = await executeQuery(
    data,
    analystActor,
    workspaceId,
    source.id,
    'select name, id from shop.customers order by id',
  );
  const figures = await createConversation(db, {
    organizationId,
    workspaceId,
    authorUserId: analystId,
    title: 'Chart and number',
  });
  await createAgentRun(db, figures, {
    status: 'completed',
    question:
      'รายงานสรุปลูกค้าและคำสั่งซื้อของสำนักงานไปรษณีย์ทุกจังหวัดในเขตภาคใต้ตอนบนประจำไตรมาสที่สามของปีงบประมาณ',
    answer: [
      'root = Stack([m, c])',
      `m = MetricCard("ลูกค้าคนแรก", "${shown.resultId}", "id", 0)`,
      `c = Chart("bar", "${shown.resultId}", "name", ["id"], "ลูกค้า")`,
    ].join('\n'),
    queryExecutionIds: [shown.executionId],
  });
  await analyst.goto(`/o/${organizationId}/w/${workspaceId}/conversations/${figures.id}`);
  await button(analyst, words.save).waitFor();
  await see(analyst, 'นครศรีธรรมราช');
  await shoot(analyst, '35-answer-chart-number');
  await button(analyst, words.save).click();
  await button(analyst, words.saveConfirm).click();
  await analyst.getByRole('link', { name: words.open }).click();
  await see(analyst, 'นครศรีธรรมราช');
  await shoot(analyst, '36-report-chart-long-title');
  await analyst.goto(base);
  await see(analyst, 'ไตรมาสที่สาม');
  await shoot(analyst, '37-list-long-title');

  await refused(
    viewer,
    '**/api/**/reports',
    'GET',
    () => viewer.goto(base),
    async () => {
      await see(viewer, en.errors.generic);
      await shoot(viewer, '38-list-load-failed');
    },
  );
  await refused(
    viewer,
    '**/api/**/reports/*',
    'GET',
    () => viewer.goto(reportUrl),
    async () => {
      await see(viewer, en.errors.generic);
      await shoot(viewer, '39-report-load-failed');
    },
  );

  await updateDataSource(data, owner, workspaceId, source.id, {
    host: reader.host === 'localhost' ? '127.0.0.1' : 'localhost',
    port: reader.port,
    database: reader.database,
    user: reader.user,
    password: reader.password,
  });
  await requestSync(data, queue, owner, workspaceId, source.id);
  await runSync(data, syncId, { lastAttempt: true });
  await allow(['customers', 'orders']);
  await viewer.goto(reportUrl);
  await see(viewer, words.hidden.data_source_changed);
  await shoot(viewer, '40-hidden-source-changed');

  await deleteDataSource(db, owner, workspaceId, source.id);
  await viewer.goto(reportUrl);
  await see(viewer, words.hidden.data_source_removed);
  await shoot(viewer, '23-hidden-source-removed');
  await viewer.goto(`${base}/${crypto.randomUUID()}`);
  await heading(viewer, en.errors.notFoundTitle);
  await shoot(viewer, '24-not-found');

  console.log(`${taken()} screenshots in ${shots}`);
  if (problems.length > 0) throw new Error(`Flow failed:\n${problems.join('\n')}`);
  console.log('reports flow passed');
} finally {
  await browser?.close();
  web.kill();
  await api.stop(true);
  await customer.drop();
  await database.drop();
}
process.exit(0);
