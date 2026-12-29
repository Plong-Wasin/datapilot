// The knowledge screens in a browser, run by `bun run flow:knowledge` against the production build.
// Proposals are made as a run would make them, with no model. Every state is shot in both languages
// at phone and desktop size. Needs the test PostgreSQL and, once,
// `bunx playwright-core install --only-shell chromium`.
import { mkdirSync, rmSync } from 'node:fs';
import { createApi } from '@datapilot/api';
import {
  createKnowledge,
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
/** Opens what waits folded, if it is not open yet. */
async function unfold(page: Page, title: string) {
  const summary = page.locator('summary', { hasText: title }).first();
  await summary.waitFor();
  const open = await summary.evaluate((el) => (el.parentElement as HTMLDetailsElement).open);
  if (!open) await summary.click();
}
const row = (page: Page, title: string) =>
  page.locator('main nav').getByRole('link', { name: title });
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
        reason: 'สัปดาห์นี้มีสามคำถามที่ใช้คำนี้โดยยังไม่มีคำนิยาม',
        impact: 'คำตอบเรื่องลูกค้าและยอดขาย',
        evidence: {
          note: 'วันที่สั่งซื้อแบ่งเป็นสองกลุ่มชัดเจน',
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
  await field(manager, words.name).fill('ยอดขายสุทธิ');
  await field(manager, words.body).fill('ยอดขายหลังหักเงินคืน ก่อนภาษี');
  await field(manager, words.unit).fill('บาท');
  await unfold(manager, words.more);
  await field(manager, words.sql).fill('delete from shop.orders');
  await press(manager, words.saveApprove);
  await see(manager, words.sqlRefusals.not_select as string);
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
  await heading(manager, 'ยอดขายสุทธิ');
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
  await field(manager, words.name).fill('  ยอดขายสุทธิ  ');
  await field(manager, words.body).fill('ยอดขายหลังหักเงินคืนและส่วนลด ก่อนภาษี');
  await press(manager, words.saveApprove);
  await see(manager, words.conflict.title);
  await see(manager, words.conflict.theirs);
  await shoot(manager, '13-conflict');
  await press(manager, words.conflict.useExisting);
  await heading(manager, 'ยอดขายสุทธิ');
  await shoot(manager, '14-conflict-resolved-compare');

  // Restore the first wording.
  await unfold(manager, words.history.title);
  const restore = fill(words.history.restoreNamed, { number: '1' });
  await press(manager, restore);
  await shoot(manager, '15-restore-confirm');
  await press(manager, words.history.restoreConfirm);
  await see(manager, fill(words.history.row, { number: '3' }));
  await heading(manager, 'ยอดขายสุทธิ');
  await shoot(manager, '16-restored');

  // An analyst writes and proposes; the admin approves.
  await analyst.goto(`${base}/new`);
  await field(analyst, words.name).fill('ลูกค้าประจำ');
  await field(analyst, words.body).fill('ลูกค้าที่สั่งซื้อตั้งแต่สองครั้งขึ้นไป');
  await shoot(analyst, '17-analyst-new');
  await press(analyst, words.submit);
  await heading(analyst, 'ลูกค้าประจำ');
  await see(analyst, words.notApproved);
  await shoot(analyst, '18-item-pending');
  await analyst.goto(netSales);
  await link(analyst, words.edit).click();
  await field(analyst, words.body).fill('ยอดขายหลังหักเงินคืนและค่าจัดส่ง ก่อนภาษี');
  await press(analyst, words.submit);
  await see(analyst, words.changeWaiting);
  await shoot(analyst, '19-item-with-waiting-change');
  await manager.goto(netSales);
  await link(manager, words.edit).click();
  await field(manager, words.body).fill('ยอดขายหลังหักเงินคืน ก่อนภาษี (ฉบับของฉัน)');
  // The form starts from the waiting wording, and another person's cannot be replaced.
  await press(manager, words.saveApprove);
  await see(manager, en.errors.KNOWLEDGE_PENDING);
  await shoot(manager, '20-pending-by-another');

  await propose('ลูกค้าที่ยังซื้ออยู่', 'ลูกค้าที่สั่งซื้อภายใน 90 วันที่ผ่านมา');
  await propose('ตะกร้าสินค้า', 'สินค้าทั้งหมดในคำสั่งซื้อเดียว');
  await propose('ลูกค้าที่หายไป', 'ไม่มีคำสั่งซื้อมาหนึ่งปีแล้ว');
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
    await row(manager, title).click();
    await manager.getByRole('heading', { level: 2, name: title }).waitFor();
  };
  await link(manager, fill(words.reviewLink, { count: '5' })).click();
  await heading(manager, words.review.title);
  await chosen('ยอดขายสุทธิ');
  await see(manager, words.difference.before);
  await shoot(manager, '24-review-change');
  // Approve with an edit.
  await chosen('ลูกค้าที่ยังซื้ออยู่');
  await see(manager, words.review.evidence);
  await shoot(manager, '25-review-new');
  await press(manager, words.review.editFirst);
  await field(manager, words.body).fill('ลูกค้าที่สั่งซื้อภายใน 60 วันที่ผ่านมา');
  await shoot(manager, '26-review-editing');
  await press(manager, words.approveWithEdit);
  await row(manager, 'ลูกค้าที่ยังซื้ออยู่').waitFor({ state: 'detached' });
  await shoot(manager, '49-after-approve');
  // Send back with a note.
  await chosen('ตะกร้าสินค้า');
  await press(manager, words.review.sendBack);
  await press(manager, words.review.sendBack);
  await see(manager, words.review.noteNeeded);
  await shoot(manager, '27-send-back-note-needed');
  await field(manager, words.review.note).fill('บอกด้วยว่านับรายการที่ยกเลิกไหม');
  await press(manager, words.review.sendBack);
  await row(manager, 'ตะกร้าสินค้า').waitFor({ state: 'detached' });
  await shoot(manager, '50-after-send-back');
  // Reject.
  await chosen('ลูกค้าที่หายไป');
  await press(manager, words.review.reject);
  await shoot(manager, '28-reject-confirm');
  await press(manager, words.review.rejectConfirm);
  await row(manager, 'ลูกค้าที่หายไป').waitFor({ state: 'detached' });
  await shoot(manager, '51-after-reject');
  // One that moved since it was read.
  await chosen('ลูกค้าประจำ');
  const other = await browser.newContext(options);
  const second = await person(other);
  await signIn(second, 'wan@test.local');
  await second.goto(`${base}/review`);
  await row(second, 'ลูกค้าประจำ').click();
  await second.getByRole('heading', { level: 2, name: 'ลูกค้าประจำ' }).waitFor();
  await press(second, words.review.approve);
  await row(second, 'ลูกค้าประจำ').waitFor({ state: 'detached' });
  await press(manager, words.review.approve);
  await see(manager, en.errors.KNOWLEDGE_MOVED);
  await shoot(manager, '29-review-moved');
  await press(manager, words.review.reload);
  await manager.getByRole('heading', { level: 2, name: 'ยอดขายสุทธิ' }).waitFor();
  await press(manager, words.review.approve);
  await see(manager, words.review.none);
  await shoot(manager, '30-review-empty');

  // Sent back: the note is read, and writing starts again from it.
  await analyst.goto(base);
  await analyst.getByRole('link', { name: /ตะกร้าสินค้า/ }).click();
  await unfold(analyst, words.history.title);
  await see(analyst, 'บอกด้วยว่านับรายการที่ยกเลิกไหม');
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
  await field(manager, words.name).fill('กำไร');
  await field(manager, words.body).fill('ราคาลบต้นทุน');
  await press(manager, words.saveDraft);
  await heading(manager, 'กำไร');
  await shoot(manager, '35-draft');
  await press(manager, words.remove);
  await shoot(manager, '36-delete-confirm');
  await press(manager, words.removeConfirm);
  await heading(manager, words.title);

  // A removed column wants a look; a closed table hides.
  await snapshot(['id', 'customer_id', 'total'], Date.now());
  await manager.goto(netSales);
  await see(manager, fill(words.notUsed.column_removed, { column: 'shop.orders.refund' }));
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
  await see(viewer, 'ลูกค้าที่ยังซื้ออยู่');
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
  await field(owner, words.name).fill('ลูกค้าที่ยังซื้ออยู่');
  await field(owner, words.body).fill('ลูกค้าที่สั่งซื้อภายในหนึ่งปีที่ผ่านมา');
  await shoot(owner, '45-organization-new');
  await press(owner, words.saveApprove);
  await heading(owner, 'ลูกค้าที่ยังซื้ออยู่');
  await shoot(owner, '46-organization-item');
  await viewer.goto(base);
  await see(viewer, words.overridden);
  await shoot(viewer, '47-overridden');
  await owner.goto(`${organizationBase}/review`);
  await see(owner, words.review.none);
  await shoot(owner, '48-organization-review-empty');

  // A save and an approval that fail.
  const fails = (route: import('playwright-core').Route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 500, json: { error: { code: 'INTERNAL' } } })
      : route.continue();
  await manager.goto(`${base}/new`);
  await field(manager, words.name).fill('กำไรขั้นต้น');
  await field(manager, words.body).fill('ยอดขายลบต้นทุนสินค้า');
  await manager.route(list, fails);
  await press(manager, words.saveApprove);
  await see(manager, en.errors.generic);
  await shoot(manager, '52-save-failed');
  await manager.unroute(list);
  await propose('ลูกค้าใหม่', 'ลูกค้าที่สั่งซื้อครั้งแรกในเดือนนี้');
  await manager.goto(`${base}/review`);
  await row(manager, 'ลูกค้าใหม่').click();
  await manager.route('**/approve', fails);
  await press(manager, words.review.approve);
  await see(manager, en.errors.generic);
  await shoot(manager, '53-approve-failed');
  await manager.unroute('**/approve');

  // Very long names, meanings and SQL.
  const longName = `ยอดขายสุทธิหลังหักเงินคืนและส่วนลด${'ของลูกค้าที่กลับมาซื้อซ้ำ'.repeat(5)}`.slice(0, 190);
  const long = await createKnowledge(data.data, actor, workspaceId, {
    type: 'metric',
    title: longName,
    body: 'ยอดรวมของคำสั่งซื้อที่ชำระแล้ว หักเงินคืน ส่วนลด และค่าจัดส่ง '.repeat(30),
    dataSourceId: source.id,
    details: { sql: `select ${Array(30).fill('sum(total)').join(', ')} from shop.orders` },
    save: 'approve',
  });
  await manager.goto(`${base}/${long.id}`);
  await see(manager, 'ยอดรวมของคำสั่งซื้อ');
  await shoot(manager, '54-long-item');
  await manager.goto(base);
  await see(manager, 'ยอดรวมของคำสั่งซื้อ');
  await shoot(manager, '55-long-list');

  // A queue of thirty, with a table and a column among it.
  const analystActor = await loadActor(db, analystId, organizationId);
  for (const [title, column] of [
    ['shop.orders', undefined],
    ['shop.orders.total', 'total'],
  ] as const) {
    await proposeKnowledge(
      data.data,
      analystActor,
      workspaceId,
      {
        type: 'table',
        title,
        body: column ? 'ยอดเงินของคำสั่งซื้อ' : 'หนึ่งแถวต่อหนึ่งคำสั่งซื้อ',
        references: [
          { dataSourceId: source.id, schema: 'shop', table: 'orders', ...(column && { column }) },
        ],
        confidence: 'low',
        reason: 'DataPilot อ่านจากชื่อตารางและคอลัมน์',
      },
      { discoveryId: crypto.randomUUID() },
    );
  }
  for (let index = 1; index <= 27; index += 1) {
    await propose(`คำศัพท์ที่ ${index}`, `ความหมายของคำศัพท์ที่ ${index}`);
  }
  await manager.goto(`${base}/review`);
  await row(manager, 'ลูกค้าใหม่').waitFor();
  await shoot(manager, '56-queue-of-thirty');
  for (const [name, title] of [
    ['57-table-proposal', 'shop.orders '],
    ['58-column-proposal', 'shop.orders.total'],
  ] as const) {
    await row(manager, title.trim()).first().click();
    await manager.getByRole('heading', { level: 2, name: title.trim(), exact: true }).waitFor();
    await shoot(manager, name);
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
  await api.stop(true);
  await database.drop();
}
