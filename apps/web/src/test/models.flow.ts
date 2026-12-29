// The model screens in a browser, run by `bun run flow:models` against the production build, with
// a local stand-in for the provider. Every state is shot in both languages at phone and desktop size.
// Needs the test PostgreSQL and, once, `bunx playwright-core install --only-shell chromium`.
import { mkdirSync, rmSync } from 'node:fs';
import { createApi } from '@datapilot/api';
import { createLogger, createOrganization, createWorkspace, loadActor } from '@datapilot/core';
import { organizationMembers, workspaceMembers } from '@datapilot/db';
import { createTestDatabase } from '@datapilot/db/testing';
import { type Browser, chromium, type Page } from 'playwright-core';
import { stubProvider } from '../../../../packages/ai/test/stubs';
import { createAuth } from '../../../api/src/auth/index.ts';
import { fill } from '../i18n';
import { en } from '../i18n/en';
import { th } from '../i18n/th';
import { dataDeps } from './data-deps';
import { flowKit, SIZES, whileHeld } from './flow-kit';

const root = new URL('../../', import.meta.url).pathname;
const shots = process.env.SHOTS_DIR ?? `${root}../../.local/screenshots/15-model-settings`;
const WEB_PORT = 5100 + Math.floor(Math.random() * 500);
const WEB = `http://localhost:${WEB_PORT}`;
const PASSWORD = 'correct-horse-battery';
const KEY = 'sk-flow-SECRET-000000-wxyz';
const words = en.models;

const { problems, shoot, person, taken } = flowKit(shots);
rmSync(shots, { recursive: true, force: true });
mkdirSync(shots, { recursive: true });

const database = await createTestDatabase();
const provider = stubProvider('ollama');
// In front of the stand-in, so that it can also never answer at all.
let stalled = false;
const front = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  idleTimeout: 0,
  fetch: (request) => {
    if (stalled) return new Promise<Response>(() => {});
    const { pathname } = new URL(request.url);
    return fetch(new Request(new URL(pathname, provider.url), request));
  },
});
const PROVIDER_URL = `http://127.0.0.1:${front.port}`;
const auth = createAuth({
  db: database.db,
  secret: 'a-secret-that-is-only-for-tests-0123456789',
  appUrl: WEB,
  trustedProxies: ['127.0.0.1'],
});
const data = dataDeps(database, { allow: ['127.0.0.1/32'] });
const { db, keyring, network } = data.data;
/** The platform offers nothing until a step of the flow says so. */
const platform: Record<string, { apiKey: string }> = {};
const api = createApi({
  logger: createLogger({ write: () => {} }),
  checkDatabase: database.ping,
  checkRedis: async () => {},
  ...data,
  models: { db, keyring, network, platform },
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
/** The tests of the last minute are forgotten, so that the flow is not held by its own limit. */
const forgetTests = () =>
  database.pool.query("delete from audit_entries where action = 'provider_connection.tested'");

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
  async function join(name: string, email: string, role?: 'admin' | 'analyst' | 'viewer') {
    const userId = await account(name, email);
    const [member] = await db
      .insert(organizationMembers)
      .values({ organizationId, userId, role: 'member' })
      .returning();
    if (!member) throw new Error('no member');
    if (role) {
      await db
        .insert(workspaceMembers)
        .values({ organizationId, workspaceId, memberId: member.id, role });
    }
  }
  await join('Wan Admin', 'wan@test.local', 'admin');
  await join('Ann Analyst', 'ann@test.local', 'analyst');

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
  const organizationUrl = `/o/${organizationId}/models`;
  const workspaceUrl = `/o/${organizationId}/w/${workspaceId}/models`;

  // Nothing yet: loading, a failure to load, then the empty screens.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await owner.route('**/provider-connections', async (route) => {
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
  await see(owner, words.connections.none);
  await owner.unroute('**/provider-connections');
  await owner.route('**/provider-connections', (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'INTERNAL' } } }),
  );
  await owner.reload();
  await see(owner, words.loadFailed);
  await shoot(owner, '02-load-failed');
  await owner.unroute('**/provider-connections');
  await owner.reload();
  await see(owner, words.connections.none);
  await shoot(owner, '03-organization-empty');
  await manager.goto(workspaceUrl);
  await see(manager, words.choice.noAccess);
  await shoot(manager, '04-workspace-nothing-to-choose');
  await analyst.goto(workspaceUrl);
  await see(analyst, words.current.none);
  await shoot(analyst, '05-analyst-nothing-chosen');
  await analyst.goto(organizationUrl);
  await see(analyst, en.errors.noPermissionTitle);
  await shoot(analyst, '06-member-organization-page');

  // Add a connection: what is missing, an address that is refused, then saved.
  await button(owner, words.add.save).click();
  await see(owner, en.fields.required);
  await shoot(owner, '07-add-missing');
  await owner.getByLabel(words.add.provider).selectOption('ollama');
  await owner.getByLabel(words.add.name).fill('Office server');
  await owner.getByLabel(words.add.address).fill('http://192.168.1.4:11434');
  await owner.getByLabel(words.add.key).fill(KEY);
  await button(owner, words.add.save).click();
  await see(owner, en.errors.ADDRESS_REFUSED);
  await shoot(owner, '08-add-address-refused');
  await owner.getByLabel(words.add.address).fill(PROVIDER_URL);
  await whileHeld(
    owner,
    '**/provider-connections',
    'POST',
    () => button(owner, words.add.save).click(),
    async () => {
      await owner.locator('form button[type="submit"]:disabled').waitFor();
      await shoot(owner, '08-saving-connection');
    },
  );
  await see(owner, fill(words.add.next, { name: 'Office server' }));
  await shoot(owner, '09-added');

  // Test it: a wrong key, an unknown model, a provider in trouble, too slow, and right.
  const panel = owner.locator('div.border-primary');
  await panel.getByLabel(words.choice.model).fill('llama3');
  const run = panel.getByRole('button', {
    name: fill(words.test.runNamed, { model: 'llama3' }),
    exact: true,
  });
  async function tried(script: Parameters<typeof provider.play>[0], message: string, name: string) {
    await forgetTests();
    provider.play(script);
    await run.click();
    await see(owner, message);
    await shoot(owner, name);
  }
  await tried({ kind: 'status', status: 401 }, words.test.reasons.auth_failed, '10-wrong-key');
  await tried(
    { kind: 'status', status: 404 },
    words.test.reasons.model_not_found,
    '11-unknown-model',
  );
  await tried({ kind: 'status', status: 503 }, words.test.reasons.overloaded, '12-provider-down');
  await button(owner, words.add.useDefault).click();
  await see(owner, words.add.useAnyway);
  await shoot(owner, '12-use-failed-confirm');
  await button(owner, en.app.cancel).click();
  stalled = true;
  await forgetTests();
  await run.click();
  await see(owner, words.test.running);
  await shoot(owner, '13-testing');
  await see(owner, words.test.reasons.timeout);
  await shoot(owner, '14-too-slow');
  stalled = false;
  await tried({ kind: 'text' }, fill(words.test.ok, { model: 'llama3' }), '15-test-passed');
  for (let turn = 0; turn < 5; turn += 1) {
    await run.click();
    await run.and(owner.locator(':enabled')).waitFor();
  }
  await see(owner, en.errors.TOO_MANY_REQUESTS);
  await shoot(owner, '16-too-many-tests');
  await panel.getByRole('button', { name: words.add.useDefault }).click();
  await see(owner, fill(words.add.used, { model: 'llama3' }));
  await shoot(owner, '17-made-default');
  await panel.getByRole('button', { name: words.add.close }).click();

  // The connection in use: replace and remove say what stops.
  await button(owner, fill(words.connections.replaceNamed, { name: 'Office server' })).click();
  await see(owner, words.connections.newKey);
  await shoot(owner, '18-replace-key');
  await owner.getByLabel(words.connections.newKey).fill(KEY);
  await whileHeld(
    owner,
    '**/provider-connections/*',
    'PATCH',
    () => button(owner, words.connections.saveKey).click(),
    async () => {
      await owner.locator('form button[type="submit"]:disabled').waitFor();
      await shoot(owner, '18-saving-key');
    },
  );
  await button(owner, fill(words.connections.replaceNamed, { name: 'Office server' })).waitFor();
  await button(owner, fill(words.connections.removeNamed, { name: 'Office server' })).click();
  await shoot(owner, '19-remove-in-use');
  await button(owner, words.connections.close).click();

  // Folded once a connection is saved.
  await button(owner, words.add.title).click();
  await shoot(owner, '30-add-opened');
  await button(owner, en.app.cancel).click();

  // Chosen elsewhere after the screen was read: the server still refuses.
  const choose = async (entries: object[], task?: string) => {
    const saved = await owner.request.put(
      `/api/organizations/${organizationId}/model-choice${task ? `?task=${task}` : ''}`,
      { headers: { origin: WEB }, data: { entries } },
    );
    if (!saved.ok()) throw new Error(`Flow failed: choice ${saved.status()}`);
  };
  const list = await owner.request.get(`/api/organizations/${organizationId}/provider-connections`);
  const connectionId = (await list.json()).connections[0].id;
  const inUse = [{ connection: { connectionId }, model: 'llama3' }];
  await choose([]);
  await owner.reload();
  await button(owner, fill(words.connections.removeNamed, { name: 'Office server' })).click();
  await choose(inUse);
  await button(owner, fill(words.connections.removeConfirm, { name: 'Office server' })).click();
  await see(owner, en.errors.CONNECTION_IN_USE);
  await shoot(owner, '20-remove-refused');
  await owner.reload();

  // Fallbacks and a model per task, with the platform's access beside the connection.
  platform.anthropic = { apiKey: 'a-platform-key-only-for-tests' };
  await owner.reload();
  await see(owner, words.connections.title);
  await owner.getByText(words.choice.perTask).click();
  await button(owner, fill(words.choice.addFallbackNamed, { task: words.tasks.default })).click();
  await see(owner, words.choice.incomplete);
  await shoot(owner, '21-fallback-incomplete');
  const defaults = owner.locator('fieldset').first();
  await defaults.getByLabel(words.choice.access).nth(1).selectOption('platform:anthropic');
  // The suggestions are the browser's own list: a screenshot cannot hold it open, so its options
  // are read and the field is shot with the list asked for.
  const field = defaults.getByLabel(words.choice.model).nth(1);
  await field.press('ArrowDown');
  const listed = await field.evaluate((input) => (input as HTMLInputElement).list?.options.length);
  if (!listed) throw new Error('Flow failed: no suggested model is listed');
  await shoot(owner, '21-model-list');
  await defaults.getByLabel(words.choice.model).nth(1).fill('claude-haiku-5-5');
  await button(owner, fill(words.choice.saveNamed, { task: words.tasks.default })).click();
  await see(owner, en.app.saved);
  await shoot(owner, '22-choice-saved');

  // The other ways a key can read: none, too short to show, and unreadable.
  const extra = owner.request;
  const post = (body: object) =>
    extra.post(`/api/organizations/${organizationId}/provider-connections`, {
      data: body,
      headers: { origin: WEB },
    });
  await post({ name: 'No key', provider: 'ollama', baseUrl: PROVIDER_URL });
  await post({ name: 'Short key', provider: 'openai', apiKey: 'short-key' });
  await post({ name: 'Old key', provider: 'gemini', apiKey: KEY });
  await database.pool.query(
    "update provider_connections set key_ciphertext = 'unreadable' where name = 'Old key'",
  );
  await owner.reload();
  await see(owner, words.connections.keyUnreadable);
  await shoot(owner, '23-connections');
  await button(owner, fill(words.connections.removeNamed, { name: 'No key' })).click();
  await see(owner, words.connections.removeUnused);
  await shoot(owner, '24-remove-unused');
  await whileHeld(
    owner,
    '**/provider-connections/*',
    'DELETE',
    () => button(owner, fill(words.connections.removeConfirm, { name: 'No key' })).click(),
    async () => {
      await owner
        .getByRole('button', { name: fill(words.connections.removeNamed, { name: 'No key' }) })
        .and(owner.locator(':disabled'))
        .waitFor();
      await shoot(owner, '24-removing');
    },
  );

  // A workspace admin chooses; an analyst reads.
  await manager.goto(workspaceUrl);
  await see(manager, words.choice.workspaceTitle);
  await shoot(manager, '25-workspace-admin');
  await button(manager, fill(words.choice.addModelNamed, { task: words.tasks.default })).click();
  await manager.locator('fieldset').first().getByLabel(words.choice.model).fill('llama3');
  await forgetTests();
  provider.play({ kind: 'text' });
  await button(manager, fill(words.test.runNamed, { model: 'llama3' })).click();
  await see(manager, fill(words.test.ok, { model: 'llama3' }));
  await shoot(manager, '26-workspace-admin-tested');
  await analyst.goto(workspaceUrl);
  await see(analyst, words.current.askAdmin);
  for (const role of ['combobox', 'textbox'] as const) {
    const found = await analyst.locator('main').getByRole(role).count();
    if (found) throw new Error(`Flow failed: an analyst sees ${found} ${role}`);
  }
  if (await analyst.locator('main button').count()) {
    throw new Error('Flow failed: an analyst sees a button');
  }
  await shoot(analyst, '27-analyst');
  await choose([{ connection: { platform: 'anthropic' }, model: 'claude-haiku-5-5' }], 'title');
  await analyst.reload();
  await see(analyst, words.current.default);
  await shoot(analyst, '31-analyst-tasks-differ');

  // With a data source there is a way to its model sharing choice.
  const saved = await owner.request.post(
    `/api/organizations/${organizationId}/workspaces/${workspaceId}/data-sources`,
    {
      headers: { origin: WEB },
      data: {
        type: 'postgresql',
        name: 'Shop',
        host: '127.0.0.1',
        port: 5432,
        database: 'shop',
        user: 'reader',
        password: 'a-password-only-for-tests',
        tls: 'off',
        modelSharing: 'schema_only',
      },
    },
  );
  if (!saved.ok()) throw new Error(`Flow failed: data source ${saved.status()}`);
  await owner.goto(organizationUrl);
  await see(owner, words.sharing.links);
  await shoot(owner, '28-sharing-links');

  // An organization admin who is in no workspace chooses, but opens no data source.
  await join('Olan Admin', 'olan@test.local');
  await database.pool.query(
    "update organization_members set role = 'admin' where user_id = (select id from \"user\" where email = 'olan@test.local')",
  );
  const orgAdmin = await person(await browser.newContext(options));
  await signIn(orgAdmin, 'olan@test.local');
  await orgAdmin.goto(organizationUrl);
  await see(orgAdmin, words.sharing.noAccess);
  await shoot(orgAdmin, '29-sharing-closed');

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
  front.stop(true);
  provider.stop();
  await api.stop(true);
  await database.drop();
}
