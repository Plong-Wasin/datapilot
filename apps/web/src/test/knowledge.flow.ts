// The knowledge screens in a browser, run by `bun run flow:knowledge` against the production build.
// Proposals are made as a run would make them, with no model. Every state is shot in both languages
// at phone and desktop size. Needs the test PostgreSQL and, once,
// `bunx playwright-core install --only-shell chromium`.
import { mkdirSync, rmSync } from 'node:fs';
import { createApi } from '@datapilot/api';
import {
  createLogger,
  createOrganization,
  createWorkspace,
  loadActor,
  proposeKnowledge,
} from '@datapilot/core';
import {
  allowedTables,
  organizationMembers,
  schemaSnapshots,
  workspaceMembers,
} from '@datapilot/db';
import { createDataSource, createTestDatabase } from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import { type Browser, chromium, type Page } from 'playwright-core';
import { createAuth } from '../../../api/src/auth/index.ts';
import { fill } from '../i18n';
import { en } from '../i18n/en';
import { th } from '../i18n/th';
import { dataDeps } from './data-deps';
import { flowKit, SIZES, whileHeld } from './flow-kit';

const root = new URL('../../', import.meta.url).pathname;
const shots = process.env.SHOTS_DIR ?? `${root}../../.local/screenshots/22-knowledge-ui`;
const WEB_PORT = 5600 + Math.floor(Math.random() * 500);
const WEB = `http://localhost:${WEB_PORT}`;
const PASSWORD = 'correct-horse-battery';
const words = en.knowledge;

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
const api = createApi({
  logger: createLogger({ write: () => {} }),
  checkDatabase: database.ping,
  checkRedis: async () => {},
  ...data,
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
const field = (page: Page, label: string) => page.getByLabel(label, { exact: true });
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 1, name, exact: true }).waitFor();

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
    return userId;
  }
  await join('Wan Admin', 'wan@test.local', 'admin');
  const analystId = await join('Ann Analyst', 'ann@test.local', 'analyst');
  await join('Vic Viewer', 'vic@test.local', 'viewer');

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
      dataType: 'text',
      nullable: true,
      comment: null,
    })),
    primaryKey: ['id'],
    foreignKeys: [],
  });
  const snapshot = (orders: string[], at: number) =>
    db.insert(schemaSnapshots).values({
      ...columns,
      objects: [table('orders', orders), table('customers', ['id', 'name'])],
      difference: {},
      createdAt: new Date(at),
    });
  await snapshot(['id', 'customer_id', 'total', 'refund'], Date.now() - 1000);
  const allow = (names: string[]) =>
    db
      .insert(allowedTables)
      .values(names.map((name) => ({ ...columns, schema: 'shop', name, kind: 'table' as const })));
  await allow(['orders', 'customers']);

  /** As a run of the analyst would. */
  async function propose(title: string, body: string) {
    const analyst = await loadActor(db, analystId, organizationId);
    await proposeKnowledge(
      data.data,
      analyst,
      workspaceId,
      {
        type: 'term',
        title,
        body,
        confidence: 'medium',
        reason: 'Three questions this week used these words with no definition.',
        impact: 'Answers about customers and sales.',
        evidence: {
          note: 'The order dates fall into two clear groups.',
          tables: [{ dataSourceId: source.id, schema: 'shop', table: 'orders' }],
        },
      },
      { discoveryId: crypto.randomUUID() },
    );
  }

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
  const organizationBase = `/o/${organizationId}/knowledge`;
  const list = `**/api/organizations/${organizationId}/workspaces/${workspaceId}/knowledge`;

  // Loading, a failure to load, then nothing written.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await manager.route(list, async (route) => {
    await held;
    await route.continue();
  });
  // Not with `shoot`: it reloads to change language, and a page still loading never settles.
  for (const language of ['th', 'en'] as const) {
    for (const [size, viewport] of Object.entries(SIZES)) {
      await manager.setViewportSize(viewport);
      await manager.goto('/');
      await manager.evaluate(
        (value) => localStorage.setItem('datapilot.language', value),
        language,
      );
      await manager.goto(base);
      await see(manager, (language === 'th' ? th : en).app.loading);
      await manager.screenshot({ path: `${shots}/01-loading.${language}.${size}.png` });
    }
  }
  await manager.setViewportSize(SIZES.desktop);
  release();
  await see(manager, words.empty);
  await manager.unroute(list);
  await manager.route(list, (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'INTERNAL' } } }),
  );
  await manager.reload();
  await button(manager, en.app.retry).waitFor();
  await shoot(manager, '02-load-failed');
  await manager.unroute(list);
  await button(manager, en.app.retry).click();
  await see(manager, words.empty);
  await shoot(manager, '03-empty');
  await viewer.goto(base);
  await see(viewer, words.emptyReader);
  await shoot(viewer, '04-empty-viewer');

  // Write and approve a metric.
  await link(manager, words.writeFirst).click();
  await heading(manager, words.newTitle);
  await shoot(manager, '05-new');
  await press(manager, words.saveApprove);
  await see(manager, en.fields.required);
  await field(manager, words.body).fill('See www.example.com');
  await press(manager, words.saveApprove);
  await see(manager, words.noLinks);
  await shoot(manager, '06-new-missing-and-link');
  await field(manager, words.type).selectOption('metric');
  await manager.getByRole('option', { name: fill(words.oneSource, { name: 'Shop' }) }).waitFor({
    state: 'attached',
  });
  await field(manager, words.where).selectOption(source.id);
  await field(manager, words.name).fill('Net sales');
  await field(manager, words.body).fill('Sales after refunds, before tax.');
  await field(manager, words.unit).fill('baht');
  await field(manager, words.sql).fill('delete from shop.orders');
  await press(manager, words.saveApprove);
  await see(manager, en.errors.SQL_REFUSED);
  await shoot(manager, '07-sql-refused');
  await field(manager, words.sql).fill('select sum(total) from shop.orders');
  await field(manager, words.table).selectOption(JSON.stringify(['shop', 'orders']));
  await field(manager, words.column).selectOption('refund');
  await press(manager, words.addTable);
  await shoot(manager, '08-metric-filled');
  await whileHeld(
    manager,
    list,
    'POST',
    () => press(manager, words.saveApprove),
    async () => {
      await button(manager, words.saveApprove).and(manager.locator(':disabled')).waitFor();
      await shoot(manager, '09-saving');
    },
  );
  await heading(manager, 'Net sales');
  await see(manager, 'Approved by Wan Admin');
  const netSales = new URL(manager.url()).pathname;
  await shoot(manager, '10-item-approved');

  // How two tables join.
  await manager.goto(`${base}/new`);
  await field(manager, words.type).selectOption('relationship');
  await see(manager, words.relationshipNeedsSource);
  await press(manager, words.saveApprove);
  await shoot(manager, '11-relationship-needs-source');
  await field(manager, words.where).selectOption(source.id);
  await field(manager, fill(words.joinTable, { side: words.joinFrom })).selectOption(
    JSON.stringify(['shop', 'orders']),
  );
  await field(manager, fill(words.joinTable, { side: words.joinTo })).selectOption(
    JSON.stringify(['shop', 'customers']),
  );
  await press(manager, words.addPair);
  await shoot(manager, '12-relationship-pairs');

  // A name that is taken.
  await manager.goto(`${base}/new`);
  await manager.getByRole('option', { name: fill(words.oneSource, { name: 'Shop' }) }).waitFor({
    state: 'attached',
  });
  await field(manager, words.type).selectOption('metric');
  await field(manager, words.where).selectOption(source.id);
  await field(manager, words.name).fill('net  sales');
  await field(manager, words.body).fill('Sales after refunds and discounts, before tax.');
  await press(manager, words.saveApprove);
  await see(manager, words.conflict.title);
  await see(manager, words.conflict.theirs);
  await shoot(manager, '13-conflict');
  await press(manager, words.conflict.useExisting);
  await heading(manager, 'Net sales');
  await shoot(manager, '14-conflict-resolved-compare');

  // Restore the first wording.
  const restore = fill(words.history.restoreNamed, { number: '1' });
  await press(manager, restore);
  await shoot(manager, '15-restore-confirm');
  await press(manager, words.history.restoreConfirm);
  await see(manager, fill(words.history.row, { number: '3' }));
  await heading(manager, 'Net sales');
  await shoot(manager, '16-restored');

  // An analyst writes and proposes; the admin approves.
  await analyst.goto(`${base}/new`);
  await field(analyst, words.name).fill('Repeat customer');
  await field(analyst, words.body).fill('A customer with two or more orders.');
  await shoot(analyst, '17-analyst-new');
  await press(analyst, words.submit);
  await heading(analyst, 'Repeat customer');
  await see(analyst, words.notApproved);
  await shoot(analyst, '18-item-pending');
  await analyst.goto(netSales);
  await link(analyst, words.edit).click();
  await field(analyst, words.body).fill('Sales after refunds and shipping, before tax.');
  await press(analyst, words.submit);
  await see(analyst, words.changeWaiting);
  await shoot(analyst, '19-item-with-waiting-change');
  await manager.goto(netSales);
  await link(manager, words.edit).click();
  await field(manager, words.body).fill('Sales after refunds, before tax. Mine.');
  // The form starts from the waiting wording, and another person's cannot be replaced.
  await press(manager, words.saveApprove);
  await see(manager, en.errors.KNOWLEDGE_PENDING);
  await shoot(manager, '20-pending-by-another');

  await propose('Active customer', 'A customer who ordered in the last 90 days.');
  await propose('Basket', 'Everything in one order.');
  await propose('Churned customer', 'No order for a year.');
  await analyst.goto(`${base}/review`);
  await see(analyst, words.review.waits);
  await shoot(analyst, '21-review-analyst');
  await manager.goto(base);
  await see(manager, fill(words.reviewLink, { count: '5' }));
  await shoot(manager, '22-list');
  await field(manager, words.filterText).fill('nothing like it');
  await see(manager, words.noMatch);
  await shoot(manager, '23-list-no-match');
  await field(manager, words.filterText).fill('');

  const chosen = async (title: string) => {
    await manager.locator('main nav').getByRole('button', { name: title }).click();
    await manager.getByRole('heading', { level: 2, name: title }).waitFor();
  };
  await link(manager, fill(words.reviewLink, { count: '5' })).click();
  await heading(manager, words.review.title);
  await chosen('Net sales');
  await see(manager, words.difference.before);
  await shoot(manager, '24-review-change');
  // Approve with an edit.
  await chosen('Active customer');
  await see(manager, words.review.why);
  await shoot(manager, '25-review-new');
  await press(manager, words.review.editFirst);
  await field(manager, words.body).fill('A customer who ordered in the last 60 days.');
  await shoot(manager, '26-review-editing');
  await press(manager, words.approveWithEdit);
  await manager
    .locator('main nav')
    .getByRole('button', { name: 'Active customer' })
    .waitFor({ state: 'detached' });
  // Send back with a note.
  await chosen('Basket');
  await press(manager, words.review.sendBack);
  await press(manager, words.review.sendBack);
  await see(manager, words.review.noteNeeded);
  await shoot(manager, '27-send-back-note-needed');
  await field(manager, words.review.note).fill('Say whether cancelled lines count.');
  await press(manager, words.review.sendBack);
  await manager
    .locator('main nav')
    .getByRole('button', { name: 'Basket' })
    .waitFor({ state: 'detached' });
  // Reject.
  await chosen('Churned customer');
  await press(manager, words.review.reject);
  await shoot(manager, '28-reject-confirm');
  await press(manager, words.review.rejectConfirm);
  await manager
    .locator('main nav')
    .getByRole('button', { name: 'Churned customer' })
    .waitFor({ state: 'detached' });
  // One that moved since it was read.
  await chosen('Repeat customer');
  const other = await browser.newContext(options);
  const second = await person(other);
  await signIn(second, 'wan@test.local');
  await second.goto(`${base}/review`);
  await second.locator('main nav').getByRole('button', { name: 'Repeat customer' }).click();
  await second.getByRole('heading', { level: 2, name: 'Repeat customer' }).waitFor();
  await press(second, words.review.approve);
  await second
    .locator('main nav')
    .getByRole('button', { name: 'Repeat customer' })
    .waitFor({ state: 'detached' });
  await press(manager, words.review.approve);
  await see(manager, en.errors.KNOWLEDGE_MOVED);
  await shoot(manager, '29-review-moved');
  await press(manager, words.review.reload);
  await manager.getByRole('heading', { level: 2, name: 'Net sales' }).waitFor();
  await press(manager, words.review.approve);
  await see(manager, words.review.none);
  await shoot(manager, '30-review-empty');

  // Sent back: the note is read, and writing starts again from it.
  await analyst.goto(base);
  await analyst.getByRole('link', { name: /Basket/ }).click();
  await see(analyst, 'Say whether cancelled lines count.');
  await shoot(analyst, '31-sent-back');
  await link(analyst, words.startAgain).click();
  await see(analyst, words.submit);
  await shoot(analyst, '32-start-again');

  // Deprecate, make true again, and delete a draft.
  await manager.goto(netSales);
  await press(manager, words.deprecate);
  await shoot(manager, '33-deprecate-confirm');
  await press(manager, words.deprecateConfirm);
  await see(manager, words.deprecatedNote);
  await shoot(manager, '34-deprecated');
  await press(manager, words.reactivate);
  await see(manager, 'Approved by Wan Admin');
  await manager.goto(`${base}/new`);
  await field(manager, words.name).fill('Margin');
  await field(manager, words.body).fill('Price minus cost.');
  await press(manager, words.saveDraft);
  await heading(manager, 'Margin');
  await shoot(manager, '35-draft');
  await press(manager, words.remove);
  await shoot(manager, '36-delete-confirm');
  await press(manager, words.removeConfirm);
  await heading(manager, words.title);

  // A removed column wants a look; a closed table hides.
  await snapshot(['id', 'customer_id', 'total'], Date.now());
  await manager.goto(netSales);
  await see(manager, words.needsReview);
  await shoot(manager, '37-needs-review');
  await db.delete(allowedTables).where(eq(allowedTables.name, 'orders'));
  await manager.reload();
  await see(manager, words.hidden);
  await shoot(manager, '38-hidden');
  await manager.goto(base);
  await see(manager, words.hidden);
  await shoot(manager, '39-list-hidden');
  await allow(['orders']);

  // What a viewer gets.
  await viewer.goto(base);
  await see(viewer, 'Active customer');
  await shoot(viewer, '40-viewer-list');
  await viewer.goto(netSales);
  await see(viewer, 'Approved by Wan Admin');
  await shoot(viewer, '41-viewer-item');
  await viewer.goto(`${base}/review`);
  await see(viewer, en.errors.noPermissionTitle);
  await shoot(viewer, '42-viewer-review');
  await viewer.goto(`${base}/new`);
  await see(viewer, en.errors.noPermissionTitle);
  await viewer.goto(`${base}/${crypto.randomUUID()}`);
  await see(viewer, en.errors.notFoundTitle);
  await shoot(viewer, '43-not-found');

  // The organization's own, which a workspace can override.
  await owner.goto(organizationBase);
  await see(owner, words.empty);
  await shoot(owner, '44-organization-empty');
  await link(owner, words.writeFirst).click();
  await field(owner, words.name).fill('Active customer');
  await field(owner, words.body).fill('A customer who ordered in the last year.');
  await shoot(owner, '45-organization-new');
  await press(owner, words.saveApprove);
  await heading(owner, 'Active customer');
  await shoot(owner, '46-organization-item');
  await viewer.goto(base);
  await see(viewer, words.overridden);
  await shoot(viewer, '47-overridden');
  await owner.goto(`${organizationBase}/review`);
  await see(owner, words.review.none);
  await shoot(owner, '48-organization-review-empty');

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
