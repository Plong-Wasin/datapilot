// The data source browser flow, run by `bun run flow:data-sources` against the production build:
// an admin connects the test PostgreSQL, chooses tables and queries, is refused a table that is
// not allowed, and an analyst then sees the source without any way to change it.
// Needs the test PostgreSQL and, once, `bunx playwright-core install --only-shell chromium`.
import { mkdirSync, rmSync } from 'node:fs';
import { createApi } from '@datapilot/api';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import {
  createLogger,
  createOrganization,
  createWorkspace,
  loadActor,
  runSync,
} from '@datapilot/core';
import { organizationMembers, workspaceMembers } from '@datapilot/db';
import { createTestDatabase } from '@datapilot/db/testing';
import { type Browser, chromium, type Page } from 'playwright-core';
import { createAuth } from '../../../api/src/auth/index.ts';
import { en } from '../i18n/en';
import { dataDeps } from './data-deps';
import { flowKit, SIZES, signOutInView } from './flow-kit';

const root = new URL('../../', import.meta.url).pathname;
const shots = process.env.SHOTS_DIR ?? `${root}../../.local/screenshots/07-web-data-sources`;
const WEB_PORT = 4500 + Math.floor(Math.random() * 500);
const WEB = `http://localhost:${WEB_PORT}`;
const PASSWORD = 'correct-horse-battery';
const words = en.dataSources;

const { problems, shoot, person, taken } = flowKit(shots);
rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });

const database = await createTestDatabase();
const customer = await createPostgresFixture();
const auth = createAuth({
  db: database.db,
  secret: 'a-secret-that-is-only-for-tests-0123456789',
  appUrl: WEB,
  trustedProxies: ['127.0.0.1'],
});

// The worker: a sync waits until the flow lets it go, so that its progress can be looked at.
let reachable = true;
let release = () => {};
let held = Promise.resolve();
const hold = () => {
  held = new Promise((resolve) => {
    release = resolve;
  });
};
// Set once the customer database has a reader: the sample shop the server offers.
let sample: string | undefined;
const api = createApi({
  logger: createLogger({ write: () => {} }),
  checkDatabase: database.ping,
  checkRedis: async () => {},
  ...dataDeps(database, {
    allow: ['127.0.0.1/32'],
    sample: () => sample,
    limits: { maxRows: 1 },
    enqueue: async (syncId, data) => {
      void held.then(() => {
        const network = reachable ? data.network : async () => ({ allow: [] });
        return runSync({ ...data, network }, syncId, { lastAttempt: true });
      });
    },
  }),
  db: database.db,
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
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { name, level: 1 }).waitFor();
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) =>
  page.locator('main').getByRole('link', { name, exact: true });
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

let browser: Browser | undefined;
try {
  const ownerId = await account('Ada Owner', 'ada@test.local');
  const analystId = await account('Ann Analyst', 'ann@test.local');
  const { id: organizationId } = await createOrganization(database.db, ownerId, {
    name: 'Siam Post Analytics',
  });
  const actor = await loadActor(database.db, ownerId, organizationId);
  const { id: workspaceId } = await createWorkspace(database.db, actor, { name: 'ฝ่ายขาย' });
  const [member] = await database.db
    .insert(organizationMembers)
    .values({ organizationId, userId: analystId, role: 'member' })
    .returning();
  if (!member) throw new Error('no member');
  await database.db
    .insert(workspaceMembers)
    .values({ organizationId, workspaceId, memberId: member.id, role: 'analyst' });
  const workspaceUrl = `/o/${organizationId}/w/${workspaceId}`;
  const reader = await customer.reader();
  const shop = await customer.reader();
  sample = `postgres://${shop.user}:${shop.password}@${shop.host}:${shop.port}/${shop.database}?sslmode=disable`;
  const writer = await customer.login(['grant insert on shop.customers to {role}']);

  browser = await chromium.launch();
  await web.stdout.getReader().read(); // "web listening on …"
  const options = {
    baseURL: WEB,
    viewport: SIZES.desktop,
    locale: 'en-US',
    reducedMotion: 'reduce' as const,
  };
  const admin = await person(await browser.newContext(options));
  const analyst = await person(await browser.newContext(options));
  await signIn(admin, 'ada@test.local');
  await signIn(analyst, 'ann@test.local');

  // Nothing connected yet.
  await analyst.goto(workspaceUrl);
  await see(analyst, words.emptyOther);
  await shoot(analyst, '01-overview-empty-analyst');
  await admin.goto(workspaceUrl);
  await see(admin, words.emptyManage);
  await button(admin, words.sample.try).waitFor();
  await signOutInView(admin);
  await shoot(admin, '02-overview-empty-admin');

  // Choose the database, enter details, test.
  await link(admin, words.connect).click();
  await heading(admin, words.connect);
  await button(admin, words.sample.try).waitFor();
  await shoot(admin, '03-choose-database');
  await button(admin, words.form.next).click();
  await shoot(admin, '04-details');
  await button(admin, words.form.test).click();
  await see(admin, en.fields.required);
  await shoot(admin, '05-details-missing');
  const fill = async (label: string, value: string) => admin.getByLabel(label).fill(value);
  await fill(words.form.name, 'Shop');
  await fill(words.form.host, reader.host);
  await fill(words.form.port, String(reader.port));
  await fill(words.form.database, reader.database);
  await fill(words.form.user, reader.user);
  await fill(words.form.password, 'wrong password');
  await admin.getByLabel(words.form.tls).selectOption('off');
  await button(admin, words.form.test).click();
  await see(admin, words.reasons.auth_failed);
  await shoot(admin, '06-test-failed');
  await fill(words.form.user, writer.user);
  await fill(words.form.password, writer.password);
  await button(admin, words.form.test).click();
  await see(admin, words.result.writableHelp);
  await shoot(admin, '07-write-capable');
  await fill(words.form.user, reader.user);
  await fill(words.form.password, reader.password);
  await button(admin, words.form.test).click();
  await button(admin, words.form.next).waitFor();
  await shoot(admin, '08-test-passed');

  // What a model may see, then save.
  await button(admin, words.form.next).click();
  await button(admin, words.form.save).click();
  await see(admin, words.sharing.required);
  await shoot(admin, '09-model-sharing');
  await admin.getByRole('radio', { name: words.sharing.schema_only, exact: true }).check();
  hold();
  reachable = false;
  await button(admin, words.form.save).click();
  await see(admin, words.setup.syncing);
  await shoot(admin, '10-syncing');

  // A reload in the middle carries on.
  await admin.reload();
  await see(admin, words.setup.syncing);
  release();
  await see(admin, words.setup.syncFailed);
  await shoot(admin, '11-sync-failed');
  reachable = true;
  await button(admin, words.setup.retrySync).click();
  await see(admin, words.tables.legend);
  await shoot(admin, '12-choose-tables');
  await admin.getByRole('checkbox', { name: 'Allow shop.customers' }).check();
  await button(admin, words.tables.save).click();
  await heading(admin, words.setup.doneTitle);
  await shoot(admin, '13-done');
  await link(admin, words.setup.open).click();

  // Query: rows cut off at the limit, then a table that is not allowed.
  await heading(admin, 'Shop');
  await admin.getByText('shop.customers', { exact: true }).click();
  await signOutInView(admin);
  await shoot(admin, '14-data-source');
  const sql = admin.getByLabel(words.query.sql, { exact: true });
  await sql.fill('SELECT id, name FROM shop.customers ORDER BY id');
  await button(admin, words.query.run).click();
  await see(admin, words.query.truncated);
  await admin.getByRole('cell', { name: 'Ann' }).waitFor();
  await shoot(admin, '15-truncated-result');
  await sql.fill('SELECT * FROM shop.orders');
  await button(admin, words.query.run).click();
  await see(admin, '"shop.orders" is not an allowed table.');
  await shoot(admin, '16-query-refused');

  await sql.fill('SELECT 1 / 0 FROM shop.customers');
  await button(admin, words.query.run).click();
  await see(admin, words.reasons.query_failed);
  await shoot(admin, '26-query-failed');

  await button(admin, words.tables.change).click();
  await see(admin, words.tables.legend);
  await shoot(admin, '17-change-tables');
  await admin.reload();
  await heading(admin, 'Shop');
  await link(admin, words.detail.edit).click();
  await heading(admin, 'Edit Shop');
  await shoot(admin, '18-edit');
  await admin.getByLabel(words.form.host).fill('localhost');
  await button(admin, en.app.save).click();
  await see(admin, en.errors.PASSWORD_REQUIRED);
  await shoot(admin, '19-edit-password-required');
  await admin.goBack();
  await heading(admin, 'Shop');
  await button(admin, words.detail.delete).click();
  await shoot(admin, '20-delete-confirm');
  await admin.keyboard.press('Escape');
  await admin.goto(workspaceUrl);
  await see(admin, words.status.ready);
  await shoot(admin, '21-overview-sources');

  // Saved with a user that can write: setup says so, and the source stays unfinished.
  await admin.goto(`${workspaceUrl}/data-sources/new`);
  await button(admin, words.form.next).click();
  await fill(words.form.name, 'Writer');
  await fill(words.form.host, writer.host);
  await fill(words.form.port, String(writer.port));
  await fill(words.form.database, writer.database);
  await fill(words.form.user, writer.user);
  await fill(words.form.password, writer.password);
  await admin.getByLabel(words.form.tls).selectOption('off');
  await button(admin, words.form.test).click();
  await button(admin, words.result.writableAnyway).click();
  await admin.getByRole('radio', { name: words.sharing.schema_only, exact: true }).check();
  await button(admin, words.form.save).click();
  await see(admin, words.tables.legend);
  await see(admin, words.result.writableHelp);
  await shoot(admin, '22-setup-write-capable');
  const writerUrl = new URL(admin.url()).pathname.replace(/\/setup$/, '');
  await admin.goto(writerUrl);
  await see(admin, words.detail.finishHelp);
  await shoot(admin, '23-setup-unfinished');

  // A password that no longer works: the test on the setup page says what to check.
  await link(admin, words.detail.edit).click();
  await fill(words.form.password, 'wrong password');
  await button(admin, en.app.save).click();
  await heading(admin, 'Writer');
  await link(admin, words.detail.finish).click();
  await see(admin, words.reasons.auth_failed);
  await shoot(admin, '24-setup-test-failed');
  await admin.goto(writerUrl);
  await button(admin, words.detail.test).click();
  await see(admin, words.result.failed);
  await shoot(admin, '27-data-source-test-failed');

  // The analyst sees the source and no way to change it.
  await analyst.goto(workspaceUrl);
  await link(analyst, 'Shop').click();
  await heading(analyst, 'Shop');
  await see(analyst, words.query.help);
  for (const name of [words.detail.test, words.detail.delete, words.tables.change]) {
    check((await button(analyst, name).count()) === 0, `an analyst sees ${name}`);
  }
  check((await link(analyst, words.detail.edit).count()) === 0, 'an analyst sees Edit');
  await shoot(analyst, '25-data-source-analyst');

  // A viewer may not query, so is told why no data source shows.
  await database.db.update(workspaceMembers).set({ role: 'viewer' });
  await analyst.goto(workspaceUrl);
  await see(analyst, words.viewerNote);
  await shoot(analyst, '28-overview-viewer');

  // One click connects the sample shop in an empty workspace.
  const trial = await createWorkspace(database.db, actor, { name: 'Trial' });
  await admin.goto(`/o/${organizationId}/w/${trial.id}`);
  await button(admin, words.sample.try).click();
  await heading(admin, 'Sample shop');
  await see(admin, 'shop.big_orders');
  await see(admin, words.sharing.schema_and_results);
  await shoot(admin, '29-sample-connected');

  // An organization admin who is in no workspace is told why they see no data.
  const orgAdminId = await account('Olan Admin', 'olan@test.local');
  await database.db
    .insert(organizationMembers)
    .values({ organizationId, userId: orgAdminId, role: 'admin' });
  const orgAdmin = await person(await browser.newContext(options));
  await signIn(orgAdmin, 'olan@test.local');
  await orgAdmin.goto(workspaceUrl);
  await see(orgAdmin, en.workspaces.notJoinedTitle);
  await signOutInView(orgAdmin);
  await shoot(orgAdmin, '30-overview-organization-admin');

  check(problems.length === 0, `\n${[...new Set(problems)].join('\n')}`);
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
  await customer.drop();
  await database.drop();
}
