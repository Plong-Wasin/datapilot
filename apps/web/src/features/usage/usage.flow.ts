// The usage screens in a browser, run by `bun run flow:usage` against the production build. Every
// state is shot in both languages at phone and desktop size. No model is called: the usage is
// written as the runs would write it.
// Needs the test PostgreSQL and, once, `bunx playwright-core install --only-shell chromium`.
import { mkdirSync, rmSync } from 'node:fs';
import { createApi } from '@datapilot/api';
import {
  createLogger,
  createOrganization,
  createWorkspace,
  loadActor,
  recordUsage,
} from '@datapilot/core';
import { organizationMembers, workspaceMembers } from '@datapilot/db';
import { createTestDatabase } from '@datapilot/db/testing';
import { type Browser, chromium, type Page } from 'playwright-core';
import { createAuth } from '../../../../api/src/auth/index.ts';
import { fill } from '../../i18n';
import { en } from '../../i18n/en';
import { th } from '../../i18n/th';
import { dataDeps } from '../../test/data-deps';
import { flowKit, SIZES, whileHeld } from '../../test/flow-kit';

const root = new URL('../../../', import.meta.url).pathname;
const shots = process.env.SHOTS_DIR ?? `${root}../../.local/screenshots/25-usage`;
const WEB_PORT = 5100 + Math.floor(Math.random() * 500);
const WEB = `http://localhost:${WEB_PORT}`;
const PASSWORD = 'correct-horse-battery';
const words = en.usage;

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
const data = dataDeps(database, {});
const { db } = data.data;
const api = createApi({
  logger: createLogger({ write: () => {} }),
  checkDatabase: database.ping,
  checkRedis: async () => {},
  ...data,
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
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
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
  const { id: sales } = await createWorkspace(db, actor, {
    name: 'ฝ่ายขาย',
    timeZone: 'Asia/Bangkok',
  });
  const { id: finance } = await createWorkspace(db, actor, {
    name: 'Finance and long-term planning for the whole group',
  });
  async function join(name: string, email: string, role?: 'admin' | 'analyst') {
    const userId = await account(name, email);
    const [member] = await db
      .insert(organizationMembers)
      .values({ organizationId, userId, role: 'member' })
      .returning();
    if (!member) throw new Error('no member');
    if (role) {
      await db
        .insert(workspaceMembers)
        .values({ organizationId, workspaceId: sales, memberId: member.id, role });
    }
    return userId;
  }
  const wan = await join('Wan Admin', 'wan@test.local', 'admin');
  const ann = await join('Ann Analyst', 'ann@test.local', 'analyst');

  browser = await chromium.launch();
  await web.stdout.getReader().read(); // "web listening on …"
  const options = {
    baseURL: WEB,
    viewport: SIZES.desktop,
    locale: 'en-US',
    reducedMotion: 'reduce' as const,
  };
  const owner = await person(await browser.newContext(options));
  const manager = await person(await browser.newContext(options));
  const analyst = await person(await browser.newContext(options));
  await signIn(owner, 'ada@test.local');
  await signIn(manager, 'wan@test.local');
  await signIn(analyst, 'ann@test.local');
  const organizationUrl = `/o/${organizationId}/usage`;
  const workspaceUrl = `/o/${organizationId}/w/${sales}/usage`;

  // Loading, a failure to load, then nothing used yet.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await owner.route('**/api/organizations/*/usage*', async (route) => {
    await held;
    await route.continue();
  });
  // Not with `shoot`: it reloads to change language, and a page still loading never settles.
  for (const language of ['th', 'en'] as const) {
    for (const [size, viewport] of Object.entries(SIZES)) {
      await owner.setViewportSize(viewport);
      await owner.goto('/');
      await owner.evaluate((value) => localStorage.setItem('datapilot.language', value), language);
      await owner.goto(organizationUrl);
      await see(owner, (language === 'th' ? th : en).app.loading);
      await owner.screenshot({ path: `${shots}/01-loading.${language}.${size}.png` });
    }
  }
  await owner.setViewportSize(SIZES.desktop);
  release();
  await see(owner, words.empty);
  await owner.unroute('**/api/organizations/*/usage*');
  await owner.route('**/api/organizations/*/usage', (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'INTERNAL' } } }),
  );
  await owner.reload();
  await see(owner, en.errors.generic);
  await shoot(owner, '02-load-failed');
  await owner.unroute('**/api/organizations/*/usage');
  await owner.reload();
  await see(owner, words.empty);
  await shoot(owner, '03-empty');

  const spend = (
    workspaceId: string | null,
    userId: string,
    provider: string,
    model: string,
    tokens: number,
    at: string,
    kind: 'run' | 'model_test' = 'run',
  ) =>
    recordUsage(db, {
      organizationId,
      workspaceId,
      userId,
      kind,
      sourceId: crypto.randomUUID(),
      provider,
      model,
      inputTokens: tokens,
      outputTokens: Math.round(tokens / 8),
      at: new Date(at),
    });
  await spend(sales, ann, 'anthropic', 'claude-sonnet-5-6', 812_400, '2026-02-10T00:00:00Z');
  await spend(sales, wan, 'anthropic', 'claude-haiku-5-5', 90_120, '2026-02-11T00:00:00Z');
  await spend(sales, ann, 'anthropic', 'claude-sonnet-5-6', 1_245_300, '2026-03-02T00:00:00Z');
  await spend(sales, wan, 'openai', 'gpt-6-luna', 33_050, '2026-03-03T00:00:00Z');
  await spend(finance, ownerId, 'openai', 'gpt-6-luna', 402_000, '2026-03-04T00:00:00Z');
  await spend(null, ownerId, 'openai', 'gpt-6-luna', 24, '2026-03-05T00:00:00Z', 'model_test');
  await owner.reload();
  await see(owner, words.noPrices);
  await shoot(owner, '04-tokens-only');

  // A price: what is missing, saving, then the estimate and what is left out of it.
  const named = (message: string, model: string) => fill(message, { model });
  // The last one is the price list's: the total and the model's row offer the same.
  const setPrice = (model: string) => button(owner, named(words.setPriceNamed, model)).last();
  const currency = () => owner.getByLabel(words.currency, { exact: true });
  await setPrice('claude-sonnet-5-6').click();
  await owner.getByLabel(words.inputPrice).fill('zz');
  await button(owner, words.savePrice).click();
  await see(owner, words.badAmount);
  await shoot(owner, '05-price-wrong');
  await owner.getByLabel(words.inputPrice).fill('3');
  await owner.getByLabel(words.outputPrice).fill('15');
  await currency().selectOption('USD');
  await whileHeld(
    owner,
    '**/usage/prices',
    'PUT',
    () => button(owner, words.savePrice).click(),
    async () => {
      await see(owner, words.saving);
      await shoot(owner, '06-saving-price');
    },
  );
  await see(owner, 'US$');
  await shoot(owner, '07-priced-in-part');

  await button(owner, named(words.setPriceNamed, 'gpt-6-luna')).first().click();
  await owner.getByLabel(words.inputPrice).fill('18');
  await owner.getByLabel(words.outputPrice).fill('72');
  await currency().selectOption('THB');
  await button(owner, words.savePrice).click();
  await see(owner, 'THB');
  await shoot(owner, '08-two-currencies');

  // A save that fails keeps the form and says why.
  await button(owner, named(words.changePriceNamed, 'gpt-6-luna')).click();
  await shoot(owner, '09-change-price');
  await owner.route('**/usage/prices', (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'INTERNAL' } } }),
  );
  await button(owner, words.savePrice).click();
  await see(owner, en.errors.generic);
  await shoot(owner, '10-save-failed');
  await owner.unroute('**/usage/prices');
  await button(owner, words.removePrice).click();
  await see(owner, words.removeConfirm);
  await shoot(owner, '11-remove-confirm');
  await button(owner, en.app.cancel).first().click();
  await button(owner, words.removePrice).click();
  await button(owner, words.removeConfirm).click();
  await see(owner, fill(words.incomplete, { model: 'gpt-6-luna' }));
  await shoot(owner, '16-price-removed');
  // A price small enough that the cost is under a hundredth.
  await setPrice('gpt-6-luna').click();
  await owner.getByLabel(words.inputPrice).fill('0.0000001');
  await owner.getByLabel(words.outputPrice).fill('0.0000001');
  await currency().selectOption('THB');
  await button(owner, words.savePrice).click();
  await see(owner, 'Less than');
  await shoot(owner, '17-under-a-hundredth');
  await owner.evaluate(() => localStorage.setItem('datapilot.theme', 'dark'));
  await owner.reload();
  await see(owner, words.byModel);
  await shoot(owner, '18-dark');
  await owner.evaluate(() => localStorage.setItem('datapilot.theme', 'light'));
  await owner.reload();
  await see(owner, words.byModel);

  await owner.getByLabel(words.month).selectOption('2026-02');
  await see(owner, 'claude-haiku-5-5');
  await shoot(owner, '12-earlier-month');

  await manager.goto(workspaceUrl);
  await see(manager, words.byMember);
  if (await manager.getByRole('button', { name: words.changePrice }).count()) {
    throw new Error('Flow failed: a workspace admin can change a price');
  }
  await shoot(manager, '13-workspace-admin');
  await analyst.goto(organizationUrl);
  await see(analyst, en.errors.noPermissionTitle);
  await shoot(analyst, '14-member-organization-page');
  await analyst.goto(workspaceUrl);
  await see(analyst, en.errors.noPermissionTitle);
  await shoot(analyst, '15-analyst-workspace-page');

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
