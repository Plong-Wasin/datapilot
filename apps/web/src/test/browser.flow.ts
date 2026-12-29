// The one browser flow, run by `bun run flow` against the production build. It walks two people
// through the app, and on every screen it takes screenshots in both languages at phone and desktop
// size, failing on a horizontal scroll or a target under 44px.
// Needs the test PostgreSQL and, once, `bunx playwright-core install --only-shell chromium`.
import { mkdirSync, rmSync } from 'node:fs';
import { createApi } from '@datapilot/api';
import { createLogger } from '@datapilot/core';
import { rateLimit } from '@datapilot/db';
import { createTestDatabase } from '@datapilot/db/testing';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { createAuth } from '../../../api/src/auth/index.ts';
import { en } from '../i18n/en';
import { th } from '../i18n/th';
import { dataDeps } from './data-deps';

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
  const messages = current === 'th' ? th : en;
  const select = page.getByLabel(messages.preferences.language, { exact: true });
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
      // A sticky header is drawn where the page is scrolled to.
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({
        path: `${shots}/${name}.${language}.${size}.png`,
        fullPage: true,
        animations: 'disabled',
      });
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

const focused = (page: Page, tag: string, text?: string) =>
  page
    .waitForFunction(
      ([tag, text]) => {
        const at = document.activeElement;
        const name = at?.getAttribute('aria-label') ?? at?.textContent;
        return at?.tagName === tag && (!text || name === text);
      },
      [tag, text ?? ''] as const,
      { timeout: 10_000 },
    )
    .catch(async () => {
      const at = await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120));
      throw new Error(`Flow failed: focus is on ${at}, not ${tag} ${text ?? ''}`);
    });
const focusedHeading = (page: Page, text?: string) => focused(page, 'H1', text);
const focusedButton = (page: Page, text: string) => focused(page, 'BUTTON', text);
const titled = async (page: Page, title: string) =>
  check((await page.title()) === `${title} - DataPilot`, `tab is named ${await page.title()}`);

async function fillSignUp(page: Page, name: string, email: string, forget: () => unknown) {
  await page.getByLabel(en.auth.name).fill(name);
  await page.getByLabel(en.auth.email).fill(email);
  await page.getByLabel(en.auth.password).fill(PASSWORD);
  await forget();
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
  ...dataDeps(database),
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

// Every person here comes from one address, more often than the sign-up limit allows.
const forgetAttempts = () => database.db.delete(rateLimit);

try {
  browser = await chromium.launch();
  await web.stdout.getReader().read(); // "web listening on …"
  const options = {
    baseURL: WEB,
    viewport: SIZES.desktop,
    locale: 'en-US',
    // No transition is caught half way by a screenshot.
    reducedMotion: 'reduce' as const,
  };
  const launched = browser;
  const newPerson = async () => person(await launched.newContext(options));
  const ownerContext = await browser.newContext(options);
  await ownerContext.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: WEB });
  const owner = await person(ownerContext);
  const guest = await newPerson();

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
  await focusedHeading(owner, en.auth.signUpTitle);
  await titled(owner, en.auth.signUpTitle);
  await shoot(owner, '03-sign-up');
  await owner.getByLabel(en.auth.name).fill('   ');
  await owner.getByLabel(en.auth.email).fill('ada@test.local');
  await owner.getByLabel(en.auth.password).fill('short');
  await button(owner, en.auth.signUp).click();
  await see(owner, en.fields.passwordShort);
  await see(owner, en.fields.blank);
  await shoot(owner, '04-sign-up-short-password');
  await fillSignUp(owner, 'Ada Owner', 'ada@test.local', forgetAttempts);
  await owner.waitForURL('**/organizations/new');
  await heading(owner, en.organizations.createTitle);
  await shoot(owner, '05-create-organization');

  // Someone signed in does not see the sign-up and sign-in forms.
  await owner.goto('/sign-in');
  await owner.waitForURL('**/organizations/new');

  // The email is taken.
  await guest.goto('/sign-up');
  await fillSignUp(guest, 'Second Ada', 'ada@test.local', forgetAttempts);
  await see(guest, en.errors.USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL);
  await shoot(guest, '06-sign-up-email-used');

  await owner.getByLabel(en.organizations.name).fill('Siam Post Analytics');
  await button(owner, en.organizations.create).click();
  await see(owner, en.workspaces.emptyAdmin);
  await shoot(owner, '07-workspaces-empty');
  const organizationUrl = new URL(owner.url()).pathname;
  await owner.getByLabel(en.workspaces.name).fill('ฝ่ายขายและการตลาดภาคตะวันออกเฉียงเหนือ');
  await button(owner, en.workspaces.create).click();
  await see(owner, en.workspaces.notJoinedTitle);
  const role = owner.getByLabel(en.workspaces.joinAs, { exact: true });
  check((await role.inputValue()) === 'admin', 'Admin is not preselected');
  await shoot(owner, '08-workspace-not-joined');
  const workspaceUrl = new URL(owner.url()).pathname;
  await button(owner, en.workspaces.join).click();
  await owner.getByText(en.workspaces.notJoinedTitle).waitFor({ state: 'detached' });
  await focusedHeading(owner);
  await shoot(owner, '09-workspace-overview-admin');
  await owner.goto(organizationUrl);
  await heading(owner, en.workspaces.title);
  await see(owner, 'ฝ่ายขาย');
  await shoot(owner, '10-workspaces');

  // Invite a second person into the only workspace.
  await navLink(owner, en.nav.members).click();
  await heading(owner, en.members.title);
  await focusedHeading(owner, en.members.title);
  await titled(owner, en.members.title);
  await see(owner, en.invitations.none);
  await see(owner, en.members.onlyOwner);
  await shoot(owner, '11-organization-members');
  const email = owner.getByLabel(en.invitations.email);
  const invite = async (address: string) => {
    await email.fill(address);
    await button(owner, en.invitations.send).click();
  };
  const linkField = owner.getByLabel(en.invitations.link, { exact: true });
  await invite('somchai.viewer@test.local');
  await see(owner, en.invitations.linkWarning);
  const oldLink = await linkField.inputValue();
  await shoot(owner, '12-invitation-link');
  await button(owner, en.invitations.copy).click();
  await button(owner, en.invitations.copied).waitFor();
  await shoot(owner, '13-link-copied');
  await invite('somchai.viewer@test.local');
  await see(owner, en.invitations.replaced);
  const link = await linkField.inputValue();
  await shoot(owner, '14-duplicate-invitation');
  await button(owner, 'Revoke the invitation for somchai.viewer@test.local').click();
  await focusedButton(owner, en.app.cancel);
  await shoot(owner, '15-revoke-confirm');
  await owner.keyboard.press('Escape');
  await focusedButton(owner, 'Revoke the invitation for somchai.viewer@test.local');

  // The replaced link, a link never made, and no link at all.
  const visitor = await newPerson();
  await visitor.goto('/invitations/accept');
  await see(visitor, en.invitations.noToken);
  await shoot(visitor, '16-accept-without-link');
  await visitor.goto(oldLink);
  await see(visitor, en.invitations.invalidHelp);
  await shoot(visitor, '17-replaced-link');
  await visitor.goto('/invitations/accept#token=never-made');
  await see(visitor, en.invitations.invalidAsk);
  check((await button(visitor, en.invitations.accept).count()) === 0, 'Accept on a bad link');
  await shoot(visitor, '18-invalid-link');

  // Signed in as someone else.
  const other = await ownerContext.newPage();
  await other.goto(link);
  await see(other, 'You are signed in as ada@test.local');
  check((await button(other, en.invitations.accept).count()) === 0, 'Accept for another account');
  await shoot(other, '19-accept-wrong-account');
  await other.close();

  // The invitee has no account yet.
  await guest.goto(link);
  await see(guest, 'Ada Owner invited you to Siam Post Analytics as Member.');
  check(!guest.url().includes('token'), 'the token is still in the address bar');
  const invited = guest.getByLabel(en.auth.email);
  check((await invited.inputValue()) === 'somchai.viewer@test.local', 'email is not filled in');
  check(!(await invited.isEditable()), 'email can be changed');
  await shoot(guest, '20-accept-signed-out');
  await guest.getByLabel(en.auth.name).fill('Somchai Viewer');
  await guest.getByLabel(en.auth.password).fill(PASSWORD);
  await forgetAttempts();
  await button(guest, en.auth.signUp).click();
  await button(guest, en.invitations.accept).waitFor();
  await shoot(guest, '21-accept-signed-in');
  await button(guest, en.invitations.accept).click();
  await guest.waitForURL(`**${workspaceUrl}`);
  await see(guest, en.workspaces.overviewMember);
  await see(guest, en.roleHelp.workspace.viewer);
  await shoot(guest, '22-workspace-overview-viewer');
  check((await navLink(guest, en.nav.members).count()) === 0, 'a viewer sees Members');
  await guest.goto(`${workspaceUrl}/members`);
  await see(guest, en.errors.noPermissionTitle);
  await guest.goto(`${organizationUrl}/members`);
  await see(guest, en.errors.noPermissionTitle);
  await shoot(guest, '23-no-permission');

  // Already a member.
  await owner.reload();
  await heading(owner, en.members.title);
  await invite('somchai.viewer@test.local');
  await see(owner, en.errors.ALREADY_MEMBER);
  await shoot(owner, '24-already-a-member');

  // A long name and email, invited to no workspace: a plain member sees whom to ask, and can leave.
  const longName = 'Nidchaphattharawadee Wongsuwannakitcharoenpongsathorn';
  const longEmail = 'nidchaphattharawadee.wongsuwannakitcharoen@regional-office.test.local';
  await owner.getByLabel(en.invitations.workspace).selectOption('');
  await invite(longEmail);
  await see(owner, en.invitations.linkWarning);
  const second = await linkField.inputValue();
  await shoot(owner, '25-invitation-long-email');
  const nida = await newPerson();
  await nida.goto(second);
  await nida.getByLabel(en.auth.name).fill(longName);
  await nida.getByLabel(en.auth.password).fill(PASSWORD);
  await forgetAttempts();
  await button(nida, en.auth.signUp).click();
  await button(nida, en.invitations.accept).click();
  await see(nida, en.workspaces.emptyMember);
  await see(nida, 'ada@test.local');
  await shoot(nida, '26-member-no-workspace');
  await nida.goto(workspaceUrl);
  await see(nida, en.errors.notFoundTitle);
  await shoot(nida, '27-not-found');
  await nida.goto(`${organizationUrl}/settings`);
  await button(nida, en.organizations.leave).click();
  await focusedButton(nida, en.app.cancel);
  await shoot(nida, '28-leave-confirm');
  await nida.keyboard.press('Escape');

  // Workspace members: add the person who is left, then nobody is.
  await owner.goto(`${workspaceUrl}/members`);
  await heading(owner, en.members.workspaceTitle);
  await owner.getByLabel(en.members.person).selectOption({ label: `${longName} (${longEmail})` });
  await shoot(owner, '29-add-member');
  await button(owner, en.members.add).click();
  await see(owner, en.members.everyoneAdded);
  await owner.getByRole('link', { name: en.members.inviteMore }).waitFor();
  await shoot(owner, '30-workspace-members');
  await button(owner, 'Remove Somchai Viewer').click();
  await focusedButton(owner, en.app.cancel);
  await shoot(owner, '31-remove-confirm');
  await button(owner, 'Remove Somchai Viewer').click();
  await button(owner, 'Remove Somchai Viewer').waitFor({ state: 'detached' });
  await focusedHeading(owner);
  await owner.goto(`${workspaceUrl}/settings`);
  await heading(owner, en.workspaces.settingsTitle);
  await shoot(owner, '32-workspace-settings');

  // Organization members and settings, in both themes.
  await owner.goto(`${organizationUrl}/members`);
  await heading(owner, en.members.title);
  await see(owner, longName);
  await shoot(owner, '33-organization-members-long-name');
  await owner.getByLabel(en.preferences.theme).selectOption('dark');
  await shoot(owner, '34-members-dark');
  await navLink(owner, en.nav.settings).click();
  await heading(owner, en.organizations.settingsTitle);
  await shoot(owner, '35-settings-dark');
  await navLink(owner, en.nav.workspaces).click();
  await heading(owner, en.workspaces.title);
  await shoot(owner, '36-workspaces-dark');
  await owner.getByLabel(en.preferences.theme).selectOption('system');
  await navLink(owner, en.nav.settings).click();
  await heading(owner, en.organizations.settingsTitle);
  await shoot(owner, '37-organization-settings');

  // Enter twice deletes nothing: the second press lands on Cancel.
  await button(owner, en.organizations.delete).focus();
  await owner.keyboard.press('Enter');
  await focusedButton(owner, en.app.cancel);
  await owner.keyboard.press('Enter');
  await focusedButton(owner, en.organizations.delete);
  await button(owner, en.organizations.delete).click();
  await shoot(owner, '38-delete-confirm');
  await owner.keyboard.press('Escape');

  // Signing in returns to the page first asked for.
  const returning = await newPerson();
  await returning.goto(`${organizationUrl}/members`);
  await returning.waitForURL('**/sign-in?next=*');
  await returning.getByLabel(en.auth.email).fill('ada@test.local');
  await returning.getByLabel(en.auth.password).fill(PASSWORD);
  await forgetAttempts();
  await button(returning, en.auth.signIn).click();
  await returning.waitForURL(`**${organizationUrl}/members`);

  // The drawer, loading, failure and unknown address.
  await owner.goto(organizationUrl);
  await heading(owner, en.workspaces.title);
  for (const language of ['th', 'en'] as const) {
    await owner.setViewportSize(SIZES.desktop);
    await switchLanguage(owner, language);
    await owner.setViewportSize(SIZES.phone);
    await button(owner, (language === 'th' ? th : en).app.openMenu).click();
    await owner.getByRole('dialog').waitFor();
    await owner.screenshot({
      path: `${shots}/39-drawer.${language}.phone.png`,
      animations: 'disabled',
    });
    count += 1;
    await inspect(owner, `39-drawer.${language}.phone`);
    await owner.keyboard.press('Escape');
  }
  // Choosing a page in the drawer moves the focus to it.
  await button(owner, en.app.openMenu).click();
  await owner.getByRole('dialog').getByRole('link', { name: en.nav.members, exact: true }).click();
  await heading(owner, en.members.title);
  await focusedHeading(owner, en.members.title);
  await owner.setViewportSize(SIZES.desktop);
  await navLink(owner, en.nav.workspaces).click();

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
  await shoot(owner, '40-loading');
  release();
  await see(owner, en.errors.network);
  await shoot(owner, '41-load-failed');
  await owner.unroute('**/api/organizations/*/members');

  await owner.goto('/nowhere');
  await see(owner, en.app.pageNotFound);
  await shoot(owner, '42-page-not-found');

  check(problems.length === 0, `\n${[...new Set(problems)].join('\n')}`);
  console.log(`flow passed, ${count} screenshots in ${shots}`);
} catch (error) {
  // What each open page showed when the flow broke.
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
