// The one browser flow, run by `bun run flow` against the production build. It walks two people
// through the app, and on every screen it takes screenshots in both languages at phone and desktop
// size, failing on a horizontal scroll or a target under 44px.
// Needs the test PostgreSQL and, once, `bunx playwright-core install --only-shell chromium`.
import { mkdirSync, rmSync } from 'node:fs';
import { createApi } from '@datapilot/api';
import { createLogger } from '@datapilot/core';
import { rateLimit } from '@datapilot/db';
import { createTestDatabase } from '@datapilot/db/testing';
import { type Browser, chromium, type Page } from 'playwright-core';
import { createAuth } from '../../../api/src/auth/index.ts';
import { en } from '../i18n/en';
import { th } from '../i18n/th';
import { dataDeps } from './data-deps';
import { flowKit, SIZES, sidebarHolds, signOutInView } from './flow-kit';

const root = new URL('../../', import.meta.url).pathname;
const shots = process.env.SHOTS_DIR ?? `${root}../../.local/screenshots/06-web-shell`;
const WEB_PORT = 3000 + Math.floor(Math.random() * 1000) + 500;
const WEB = `http://localhost:${WEB_PORT}`;
const PASSWORD = 'correct-horse-battery';
const LONG_WORKSPACE = 'ฝ่ายขายและการตลาดภาคตะวันออกเฉียงเหนือ';

const check = (condition: unknown, what: string) => {
  if (!condition) throw new Error(`Flow failed: ${what}`);
};

const kit = flowKit(shots);
const { problems, inspect, switchLanguage, shoot, person } = kit;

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
  await owner.emulateMedia({ colorScheme: 'dark' });
  await shoot(owner, '43-sign-in-dark');
  await owner.emulateMedia({ colorScheme: 'light' });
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

  // The organization and its first workspace come from one form.
  const firstWorkspace = owner.getByLabel(en.organizations.firstWorkspace);
  check((await firstWorkspace.inputValue()) === 'General', 'the workspace name is not prefilled');
  await owner.getByLabel(en.organizations.name).fill('Siam Post Analytics');
  // The second step fails: the organization stays, and its list says how to go on.
  await owner.route('**/api/organizations/*/workspaces', (route) =>
    route.request().method() === 'POST' ? route.abort() : route.continue(),
  );
  await button(owner, en.organizations.create).click();
  await see(owner, en.organizations.workspaceFailed);
  await shoot(owner, '07-workspaces-empty');
  await owner.unroute('**/api/organizations/*/workspaces');
  const organizationUrl = new URL(owner.url()).pathname;
  await owner.getByLabel(en.workspaces.name).fill(LONG_WORKSPACE);
  await button(owner, en.workspaces.create).click();
  await see(owner, en.workspaces.overviewManage);

  // When both succeed, the person lands in the workspace.
  const founder = await newPerson();
  await founder.goto('/sign-up');
  await fillSignUp(founder, 'Fon Founder', 'fon@test.local', forgetAttempts);
  await founder.getByLabel(en.organizations.name).fill('Fon Trading');
  await button(founder, en.organizations.create).click();
  await founder.waitForURL('**/o/*/w/*');
  await heading(founder, 'General');
  await shoot(founder, '44-first-workspace');
  // An owner reads data everywhere, so is not told otherwise.
  check(
    (await owner.getByText(en.workspaces.notJoinedTitle).count()) === 0,
    'an owner is warned that they cannot read data',
  );
  await signOutInView(owner);
  await shoot(owner, '08-workspace-owner');
  const workspaceUrl = new URL(owner.url()).pathname;
  // Joining stays possible, on the members page.
  await owner.goto(`${workspaceUrl}/members`);
  await owner.getByLabel(en.members.person).selectOption({ label: 'Ada Owner (ada@test.local)' });
  await owner.getByLabel(en.members.role, { exact: true }).selectOption('admin');
  await button(owner, en.members.add).click();
  await button(owner, 'Remove Ada Owner').waitFor();
  await owner.goto(workspaceUrl);
  await see(owner, en.roleHelp.workspace.admin);
  await shoot(owner, '09-workspace-overview-admin');
  await owner.goto(organizationUrl);
  await heading(owner, en.workspaces.title);
  await see(owner, 'ฝ่ายขาย');
  await shoot(owner, '10-workspaces');

  // Invite a second person into the only workspace.
  await navLink(owner, en.members.title).click();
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
  const workspaceRole = owner.getByLabel(en.invitations.workspaceRole);
  check((await workspaceRole.inputValue()) === 'analyst', 'Analyst is not preselected');
  await workspaceRole.selectOption('viewer');
  // On a phone the link is below the fold: it takes the focus and is scrolled to.
  await owner.setViewportSize(SIZES.phone);
  await invite('phone.guest@test.local');
  await see(owner, en.invitations.linkWarning);
  await owner.waitForFunction(() => {
    const at = document.activeElement;
    if (!(at instanceof HTMLInputElement) || !at.readOnly) return false;
    const box = at.getBoundingClientRect();
    return box.top >= 0 && box.bottom <= window.innerHeight;
  });
  await owner.screenshot({ path: `${shots}/45-link-in-view.en.phone.png` });
  await owner.setViewportSize(SIZES.desktop);
  await button(owner, 'Revoke the invitation for phone.guest@test.local').click();
  await button(owner, en.invitations.revokeConfirm).click();
  await see(owner, en.invitations.none);
  await owner.reload();
  await heading(owner, en.members.title);
  await workspaceRole.selectOption('viewer');
  await invite('somchai.viewer@test.local');
  await see(owner, en.invitations.linkWarning);
  const oldLink = await linkField.inputValue();
  await shoot(owner, '12-invitation-link');
  await button(owner, en.invitations.copy).click();
  await button(owner, en.app.copied).waitFor();
  await shoot(owner, '13-link-copied');
  await invite('somchai.viewer@test.local');
  await see(owner, en.invitations.replaced);
  const link = await linkField.inputValue();
  await shoot(owner, '14-duplicate-invitation');
  await button(owner, 'Revoke the invitation for somchai.viewer@test.local').click();
  await focusedButton(owner, en.invitations.keep);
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
  await guest.emulateMedia({ colorScheme: 'dark' });
  await shoot(guest, '46-invitation-dark');
  await guest.emulateMedia({ colorScheme: 'light' });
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
  check((await navLink(guest, en.members.workspaceTitle).count()) === 0, 'a viewer sees Members');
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
  // A long name and email stay inside the sidebar, and are readable in full.
  await sidebarHolds(nida, 'aside');
  await signOutInView(nida);
  for (const text of [longName, longEmail]) {
    check((await nida.locator('aside').getByTitle(text).textContent()) === text, `${text} is lost`);
  }
  await nida.setViewportSize(SIZES.phone);
  await button(nida, en.app.openMenu).click();
  await nida.getByRole('dialog').waitFor();
  await sidebarHolds(nida, '[role="dialog"]');
  await nida.screenshot({ path: `${shots}/47-drawer-long-name.en.phone.png` });
  await inspect(nida, '47-drawer-long-name.en.phone');
  await nida.keyboard.press('Escape');
  await nida.setViewportSize(SIZES.desktop);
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
  await see(owner, en.members.everyoneAddedInvite);
  // Inviting is offered right here, with this workspace chosen.
  const here = owner.getByLabel(en.invitations.workspace);
  check(
    (await here.locator('option:checked').textContent()) === LONG_WORKSPACE,
    'this workspace is not preselected',
  );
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
  await button(owner, en.app.save).click();
  await see(owner, en.app.saved);
  await shoot(owner, '48-settings-saved');
  await owner.getByLabel(en.workspaces.timeZone).selectOption('Asia/Bangkok');
  await button(owner, en.workspaces.saveTimeZone).click();
  await button(owner, en.workspaces.saveTimeZone).and(owner.locator(':enabled')).waitFor();
  await see(owner, en.app.saved);
  await shoot(owner, '50-time-zone-saved');
  await owner.reload();
  await heading(owner, en.workspaces.settingsTitle);
  check(
    (await owner.getByLabel(en.workspaces.timeZone).inputValue()) === 'Asia/Bangkok',
    'the time zone is not kept',
  );

  // Organization members and settings, in both themes.
  await owner.goto(`${organizationUrl}/members`);
  await heading(owner, en.members.title);
  await see(owner, longName);
  await shoot(owner, '33-organization-members-long-name');
  await button(owner, `Remove ${longName}`).click();
  await focusedButton(owner, en.app.cancel);
  await shoot(owner, '49-remove-organization-member');
  await owner.keyboard.press('Escape');
  await owner.getByLabel(en.preferences.theme).selectOption('dark');
  await shoot(owner, '34-members-dark');
  await navLink(owner, en.organizations.settingsTitle).click();
  await heading(owner, en.organizations.settingsTitle);
  await shoot(owner, '35-settings-dark');
  await navLink(owner, en.nav.workspaces).click();
  await heading(owner, en.workspaces.title);
  await shoot(owner, '36-workspaces-dark');
  await owner.getByLabel(en.preferences.theme).selectOption('system');
  await navLink(owner, en.organizations.settingsTitle).click();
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
  let drawers = 0;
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
    drawers += 1;
    await inspect(owner, `39-drawer.${language}.phone`);
    await owner.keyboard.press('Escape');
  }
  // Choosing a page in the drawer moves the focus to it.
  await button(owner, en.app.openMenu).click();
  await owner
    .getByRole('dialog')
    .getByRole('link', { name: en.members.title, exact: true })
    .click();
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
  await navLink(owner, en.members.title).waitFor();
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
  console.log(`flow passed, ${kit.taken() + drawers} screenshots in ${shots}`);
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
