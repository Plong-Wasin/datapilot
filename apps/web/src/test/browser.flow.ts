// The one browser flow, run by `bun run flow` against the production build. It walks two people
// through the app, and on every screen it takes screenshots in both languages at phone and desktop
// size, failing on a horizontal scroll or a target under 44px.
// Needs the test PostgreSQL and, once, `bunx playwright-core install --only-shell chromium`.
import { mkdirSync, rmSync } from 'node:fs';
import { createApi } from '@datapilot/api';
import { createLogger } from '@datapilot/core';
import { createTestDatabase } from '@datapilot/db/testing';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { createAuth } from '../../../api/src/auth/index.ts';
import { en } from '../i18n/en';
import { th } from '../i18n/th';

const root = new URL('../../', import.meta.url).pathname;
const shots = process.env.SHOTS_DIR ?? `${root}../../.local/screenshots/06-web-shell`;
const WEB_PORT = 3000 + Math.floor(Math.random() * 1000) + 500;
const WEB = `http://localhost:${WEB_PORT}`;
const PASSWORD = 'correct-horse-battery';
const SIZES = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } };

const check = (condition: unknown, what: string) => {
  if (!condition) throw new Error(`Flow failed: ${what}`);
};

const problems: string[] = [];
let count = 0;

async function inspect(page: Page, name: string) {
  const found = await page.evaluate(() => {
    const out: string[] = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth) {
      out.push(`horizontal scroll ${doc.scrollWidth} > ${doc.clientWidth}`);
    }
    for (const el of document.querySelectorAll('a[href], button, input, select, textarea')) {
      const box = el.getBoundingClientRect();
      // Hidden, or the skip link until it has focus.
      if (box.width <= 1 || box.height <= 1 || el.closest('[aria-hidden="true"]')) continue;
      if (box.height < 43.5 || box.width < 43.5) {
        out.push(
          `target ${Math.round(box.width)}x${Math.round(box.height)}: ${el.outerHTML.slice(0, 90)}`,
        );
      }
    }
    return out;
  });
  problems.push(...found.map((problem) => `${name}: ${problem}`));
}

async function switchLanguage(page: Page, language: 'th' | 'en') {
  const current = await page.evaluate(() => document.documentElement.lang);
  if (current === language) return;
  const select = page.getByLabel((current === 'th' ? th : en).preferences.language);
  if (await select.isVisible()) await select.selectOption(language);
  else {
    await page.evaluate((value) => localStorage.setItem('datapilot.language', value), language);
    await page.reload();
    await page.waitForLoadState('networkidle');
  }
}

/** Ends in English at desktop size, where the flow carries on. */
async function shoot(page: Page, name: string) {
  for (const language of ['th', 'en'] as const) {
    await page.setViewportSize(SIZES.desktop);
    await switchLanguage(page, language);
    for (const [size, viewport] of Object.entries(SIZES)) {
      await page.setViewportSize(viewport);
      await page.screenshot({ path: `${shots}/${name}.${language}.${size}.png`, fullPage: true });
      count += 1;
      await inspect(page, `${name}.${language}.${size}`);
    }
  }
  await page.setViewportSize(SIZES.desktop);
}

async function person(context: BrowserContext) {
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  return page;
}

const see = (page: Page, text: string) =>
  page.getByText(text, { exact: false }).filter({ visible: true }).first().waitFor();
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { name, level: 1 }).waitFor();
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const navLink = (page: Page, name: string) =>
  page.locator('aside').getByRole('link', { name, exact: true });

async function fillSignUp(page: Page, name: string, email: string) {
  await page.getByLabel(en.auth.name).fill(name);
  await page.getByLabel(en.auth.email).fill(email);
  await page.getByLabel(en.auth.password).fill(PASSWORD);
  await button(page, en.auth.signUp).click();
}

rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });

const database = await createTestDatabase();
const auth = createAuth({
  db: database.db,
  secret: 'a-secret-that-is-only-for-tests-0123456789',
  appUrl: WEB,
  trustedProxies: ['127.0.0.1'],
});
const api = createApi({
  logger: createLogger({ write: () => {} }),
  checkDatabase: database.ping,
  checkRedis: async () => {},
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
let browser: Browser | undefined;

try {
  browser = await chromium.launch();
  await web.stdout.getReader().read(); // "web listening on …"
  const options = { baseURL: WEB, viewport: SIZES.desktop, locale: 'en-US' };
  const owner = await person(await browser.newContext(options));
  const guest = await person(await browser.newContext(options));

  // Sign up, create the organization and the workspace.
  await owner.goto('/');
  await owner.waitForURL('**/sign-in');
  await heading(owner, en.auth.signInTitle);
  await shoot(owner, '01-sign-in');
  await owner.getByLabel(en.auth.email).fill('nobody@test.local');
  await owner.getByLabel(en.auth.password).fill(PASSWORD);
  await button(owner, en.auth.signIn).click();
  await see(owner, en.errors.INVALID_EMAIL_OR_PASSWORD);
  await shoot(owner, '02-sign-in-refused');
  await owner.getByRole('link', { name: en.auth.toSignUp }).click();
  await heading(owner, en.auth.signUpTitle);
  await shoot(owner, '03-sign-up');
  await fillSignUp(owner, 'Ada Owner', 'ada@test.local');
  await owner.waitForURL('**/organizations/new');
  await heading(owner, en.organizations.createTitle);
  await shoot(owner, '04-create-organization');
  await owner.getByLabel(en.organizations.name).fill('Siam Post Analytics');
  await button(owner, en.organizations.create).click();
  await see(owner, en.workspaces.emptyAdmin);
  await shoot(owner, '05-workspaces-empty');
  const organizationUrl = new URL(owner.url()).pathname;
  await owner.getByLabel(en.workspaces.name).fill('ฝ่ายขายและการตลาดภาคตะวันออกเฉียงเหนือ');
  await button(owner, en.workspaces.create).click();
  await see(owner, en.workspaces.notJoinedTitle);
  await shoot(owner, '06-workspace-not-joined');
  const workspaceUrl = new URL(owner.url()).pathname;
  await owner.goto(organizationUrl);
  await heading(owner, en.workspaces.title);
  await see(owner, 'ฝ่ายขาย');
  await shoot(owner, '07-workspaces');

  // Invite a second person.
  await navLink(owner, en.nav.members).click();
  await heading(owner, en.members.title);
  await see(owner, en.invitations.none);
  await shoot(owner, '08-organization-members');
  await owner.getByLabel(en.invitations.email).fill('somchai.viewer@test.local');
  await button(owner, en.invitations.send).click();
  await see(owner, en.invitations.linkWarning);
  const link = await owner.getByLabel(en.invitations.link, { exact: true }).inputValue();
  await shoot(owner, '09-invitation-link');

  // The invitee has no account yet.
  await guest.goto('/invitations/accept');
  await see(guest, en.invitations.noToken);
  await shoot(guest, '10-accept-without-link');
  await guest.goto(link);
  await see(guest, en.invitations.acceptHelp);
  check(!guest.url().includes('token'), 'the token is still in the address bar');
  await shoot(guest, '11-accept-signed-out');
  await fillSignUp(guest, 'Somchai Viewer', 'somchai.viewer@test.local');
  await button(guest, en.invitations.accept).waitFor();
  await shoot(guest, '12-accept-signed-in');
  await button(guest, en.invitations.accept).click();
  await see(guest, en.workspaces.emptyMember);
  await shoot(guest, '13-member-no-workspace');
  check((await navLink(guest, en.nav.members).count()) === 0, 'a member sees Members');
  check((await navLink(guest, en.nav.settings).count()) === 0, 'a member sees Settings');
  check((await guest.getByLabel(en.workspaces.name).count()) === 0, 'a member can create');
  await guest.goto(`${organizationUrl}/members`);
  await see(guest, en.errors.noPermissionTitle);
  await shoot(guest, '14-no-permission');
  await guest.goto(workspaceUrl);
  await see(guest, en.errors.notFoundTitle);
  await shoot(guest, '15-not-found');

  // The owner adds the invitee to the workspace as a viewer.
  await owner.goto(workspaceUrl);
  await button(owner, en.workspaces.join).click();
  await owner.getByText(en.workspaces.notJoinedTitle).waitFor({ state: 'detached' });
  await shoot(owner, '16-workspace-overview-manager');
  await navLink(owner, en.nav.members).first().click();
  await heading(owner, en.members.workspaceTitle);
  await owner.getByLabel(en.members.person).selectOption({
    label: 'Somchai Viewer (somchai.viewer@test.local)',
  });
  await button(owner, en.members.add).click();
  await see(owner, en.members.everyoneAdded);
  await shoot(owner, '17-workspace-members');
  await button(owner, 'Remove Somchai Viewer').click();
  await shoot(owner, '18-remove-confirm');
  await button(owner, en.app.cancel).click();
  await navLink(owner, en.nav.settings).first().click();
  await heading(owner, en.workspaces.settingsTitle);
  await shoot(owner, '19-workspace-settings');
  await owner.goto(`${organizationUrl}/settings`);
  await heading(owner, en.organizations.settingsTitle);
  await shoot(owner, '20-organization-settings');

  // The viewer sees the workspace, and nothing that manages it.
  await guest.goto(organizationUrl);
  await guest.getByRole('link', { name: /ฝ่ายขาย/ }).click();
  await see(guest, en.workspaces.overviewMember);
  await shoot(guest, '21-workspace-overview-viewer');
  check((await navLink(guest, en.nav.members).count()) === 0, 'a viewer sees Members');
  check((await navLink(guest, en.nav.settings).count()) === 0, 'a viewer sees Settings');
  await guest.goto(`${workspaceUrl}/members`);
  await see(guest, en.errors.noPermissionTitle);

  // The drawer, loading, failure, dark and unknown address.
  await owner.goto(organizationUrl);
  await heading(owner, en.workspaces.title);
  for (const language of ['th', 'en'] as const) {
    await owner.setViewportSize(SIZES.desktop);
    await switchLanguage(owner, language);
    await owner.setViewportSize(SIZES.phone);
    await button(owner, (language === 'th' ? th : en).app.openMenu).click();
    await owner.getByRole('dialog').waitFor();
    await owner.waitForTimeout(400);
    await owner.screenshot({ path: `${shots}/22-drawer.${language}.phone.png` });
    count += 1;
    await inspect(owner, `22-drawer.${language}.phone`);
    await owner.keyboard.press('Escape');
  }
  await owner.setViewportSize(SIZES.desktop);
  await owner.getByLabel(en.preferences.theme).selectOption('dark');
  await shoot(owner, '23-workspaces-dark');
  await owner.getByLabel(en.preferences.theme).selectOption('system');

  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await owner.route('**/api/organizations/*/members', async (route) => {
    await held;
    await route.abort();
  });
  await owner.goto(`${organizationUrl}/members`);
  await navLink(owner, en.nav.members).waitFor();
  await see(owner, en.app.loading);
  // No reload while the request is held: the language is changed in place.
  await shoot(owner, '24-loading');
  release();
  await see(owner, en.errors.network);
  await shoot(owner, '25-load-failed');
  await owner.unroute('**/api/organizations/*/members');

  await owner.goto('/nowhere');
  await see(owner, en.app.pageNotFound);
  await shoot(owner, '26-page-not-found');

  check(problems.length === 0, `\n${[...new Set(problems)].join('\n')}`);
  console.log(`flow passed, ${count} screenshots in ${shots}`);
} finally {
  await browser?.close();
  web.kill();
  await api.stop(true);
  await database.drop();
}
