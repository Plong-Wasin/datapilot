// The model screens against the real API and a local stand-in for a provider.
import './dom';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { createOrganization, createWorkspace, loadActor } from '@datapilot/core';
import { organizationMembers, workspaceMembers } from '@datapilot/db';
import type { ReactNode } from 'react';
import { stubProvider } from '../../../../packages/ai/test/stubs';
import { organizationApi, saveChoice } from '../features/models/api';
import { OrganizationModels, WorkspaceModels } from '../features/models/screens';
import { fill, I18nProvider } from '../i18n';
import { en } from '../i18n/en';
import { call } from '../lib/api';
import { startApi } from './api';
import { APP_ORIGIN, cleanup, fireEvent, render, screen, waitFor, within } from './dom';

const words = en.models;
const KEY = 'sk-web-SECRET-000000-wxyz';
const provider = stubProvider('ollama');
let api: Awaited<ReturnType<typeof startApi>>;

beforeAll(async () => {
  const direct = globalThis.fetch;
  api = await startApi({ allow: ['127.0.0.1/32'] });
  const app = globalThis.fetch;
  // The API runs in this process: what it sends to the provider goes to the network.
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(APP_ORIGIN) ? app(input, init) : direct(input, init);
  }) as typeof fetch;
}, 60_000);
afterEach(() => {
  cleanup();
  provider.play({ kind: 'text' });
});
afterAll(async () => {
  provider.stop();
  await api?.stop();
}, 60_000);

const show = (node: ReactNode) => render(<I18nProvider initial="en">{node}</I18nProvider>);
const see = (text: string) => screen.findByText(text, { exact: false }, { timeout: 5000 });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const sourceLink = (_workspace: string, _source: string, label: string) => (
  <a href="/source">{label}</a>
);

async function organization() {
  const owner = await api.signIn('Owner');
  const { id: organizationId } = await createOrganization(api.database.db, owner.userId, {
    name: 'Acme',
  });
  const actor = await loadActor(api.database.db, owner.userId, organizationId);
  const { id: workspaceId } = await createWorkspace(api.database.db, actor, { name: 'Sales' });
  return { owner, organizationId, workspace: { id: workspaceId, name: 'Sales' } };
}

type Place = Awaited<ReturnType<typeof organization>>;

const connections = (at: Place) => organizationApi(at.organizationId)['provider-connections'];

const connection = (at: Place) =>
  call(
    connections(at).post({
      name: 'Office',
      provider: 'ollama',
      baseUrl: provider.url,
      apiKey: KEY,
    }),
  );

const organizationScreen = (at: Place) => (
  <OrganizationModels
    organizationId={at.organizationId}
    admin
    workspaces={[at.workspace]}
    sourceLink={sourceLink}
  />
);

/** Adds a connection through the form, then tests it with a model. */
async function addAndTest(at: Place, model = 'llama') {
  show(organizationScreen(at));
  await see(words.connections.none);
  type(words.add.provider, 'ollama');
  type(words.add.name, 'Office');
  type(words.add.address, provider.url);
  type(words.add.key, KEY);
  press(words.add.save);
  const heading = await see(fill(words.add.next, { name: 'Office' }));
  const setup = within(heading.parentElement as HTMLElement);
  fireEvent.change(setup.getByLabelText(words.choice.model), { target: { value: model } });
  fireEvent.click(setup.getByRole('button', { name: fill(words.test.runNamed, { model }) }));
  return setup;
}

describe('connecting a provider', () => {
  test('a tested model becomes the default, and only the key’s end is shown', async () => {
    const at = await organization();
    const setup = await addAndTest(at);
    expect(setup.getByText(words.test.cost)).toBeTruthy();
    await see(fill(words.test.ok, { model: 'llama' }));
    fireEvent.click(setup.getByRole('button', { name: words.add.useDefault }));
    await see(fill(words.add.used, { model: 'llama' }));
    await see(fill(words.connections.keyTail, { tail: '····wxyz' }));
    await see(
      fill(words.connections.usedBy, {
        uses: fill(words.connections.organizationUse, { task: words.tasks.default }),
      }),
    );
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  test.each([
    ['a wrong key', { kind: 'status', status: 401 } as const, words.test.reasons.auth_failed],
    [
      'an unknown model',
      { kind: 'status', status: 404 } as const,
      words.test.reasons.model_not_found,
    ],
    [
      'a provider that is down',
      { kind: 'status', status: 503 } as const,
      words.test.reasons.overloaded,
    ],
  ])('%s is said in plain words', async (_name, script, message) => {
    const at = await organization();
    provider.play(script);
    await addAndTest(at);
    await see(message);
    expect(screen.queryByText(fill(words.test.ok, { model: 'llama' }))).toBeNull();
  });

  test('a server nobody answers at cannot be reached', async () => {
    const at = await organization();
    await call(
      connections(at).post({ name: 'Gone', provider: 'ollama', baseUrl: 'http://127.0.0.1:1' }),
    );
    show(organizationScreen(at));
    await screen.findByRole('button', {
      name: fill(words.connections.removeNamed, { name: 'Gone' }),
    });
    press(fill(words.choice.addModelNamed, { task: words.tasks.default }));
    type(words.choice.model, 'llama');
    press(fill(words.test.runNamed, { model: 'llama' }));
    await see(words.test.reasons.unreachable);
  });

  test('removing the connection in use says what stops, and is refused', async () => {
    const at = await organization();
    const { id } = await connection(at);
    const entry = { connection: { connectionId: id }, model: 'llama' };
    await saveChoice({ organizationId: at.organizationId }, undefined, [entry]);
    await saveChoice(
      { organizationId: at.organizationId, workspaceId: at.workspace.id },
      'analysis',
      [entry],
    );
    show(organizationScreen(at));
    await screen.findByRole('button', {
      name: fill(words.connections.removeNamed, { name: 'Office' }),
    });
    const uses = [
      fill(words.connections.organizationUse, { task: words.tasks.default }),
      fill(words.connections.workspaceUse, { workspace: 'Sales', task: words.tasks.analysis }),
    ].join('; ');

    press(fill(words.connections.replaceNamed, { name: 'Office' }));
    await see(fill(words.connections.replaceUsed, { uses }));
    press(en.app.cancel);

    press(fill(words.connections.removeNamed, { name: 'Office' }));
    await see(fill(words.connections.removeUsed, { uses }));
    expect(
      screen.queryByRole('button', {
        name: fill(words.connections.removeConfirm, { name: 'Office' }),
      }),
    ).toBeNull();
    press(words.connections.close);
    expect(screen.queryByText(fill(words.connections.removeUsed, { uses }))).toBeNull();
  });

  test('a connection chosen meanwhile is still refused by the server', async () => {
    const at = await organization();
    const { id } = await connection(at);
    show(organizationScreen(at));
    await screen.findByRole('button', {
      name: fill(words.connections.removeNamed, { name: 'Office' }),
    });
    await saveChoice({ organizationId: at.organizationId }, undefined, [
      { connection: { connectionId: id }, model: 'llama' },
    ]);
    press(fill(words.connections.removeNamed, { name: 'Office' }));
    press(fill(words.connections.removeConfirm, { name: 'Office' }));
    await see(en.errors.CONNECTION_IN_USE);
    expect((await call(connections(at).get())).connections).toHaveLength(1);
  });

  test('the default button is primary only after a test passed', async () => {
    const at = await organization();
    provider.play({ kind: 'status', status: 404 });
    const setup = await addAndTest(at);
    await see(words.test.reasons.model_not_found);
    const defaultButton = () => setup.getByRole('button', { name: words.add.useDefault });
    expect(defaultButton().className).not.toContain('bg-primary');
    expect(setup.queryByRole('button', { name: words.add.replaceKey })).toBeNull();
    provider.play({ kind: 'text' });
    fireEvent.click(
      setup.getByRole('button', { name: fill(words.test.runNamed, { model: 'llama' }) }),
    );
    await see(fill(words.test.ok, { model: 'llama' }));
    expect(defaultButton().className).toContain('bg-primary');
  });

  test('after a refused key, the box opens the form that replaces it', async () => {
    const at = await organization();
    provider.play({ kind: 'status', status: 401 });
    const setup = await addAndTest(at);
    await see(words.test.reasons.auth_failed);
    expect(screen.queryByLabelText(words.connections.newKey)).toBeNull();
    fireEvent.click(setup.getByRole('button', { name: words.add.replaceKey }));
    type(words.connections.newKey, `${KEY}-new`);
    press(words.connections.saveKey);
    // The refusal was of the old key.
    // A boolean, since printing a whole element on each retry outlasts the wait.
    await waitFor(() =>
      expect(screen.queryByText(words.test.reasons.auth_failed) === null).toBe(true),
    );
  });

  test('with a connection saved, the form is folded, and its result takes its place', async () => {
    const at = await organization();
    await connection(at);
    show(organizationScreen(at));
    const open = await screen.findByRole('button', { name: words.add.title });
    expect(screen.queryByLabelText(words.add.name)).toBeNull();
    fireEvent.click(open);
    type(words.add.provider, 'ollama');
    type(words.add.name, 'Second');
    type(words.add.address, provider.url);
    press(words.add.save);
    const box = (await see(fill(words.add.next, { name: 'Second' }))).parentElement;
    await waitFor(() => expect(document.activeElement === box).toBe(true));
    expect(screen.queryByLabelText(words.add.name)).toBeNull();
    press(words.add.close);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: words.add.title }));
  });
});

describe('choosing models', () => {
  const save = () =>
    screen.getByRole('button', {
      name: fill(words.choice.saveNamed, { task: words.tasks.default }),
    }) as HTMLButtonElement;

  test('saving waits for a choice that differs from the saved one', async () => {
    const at = await organization();
    const { id } = await connection(at);
    await saveChoice({ organizationId: at.organizationId }, undefined, [
      { connection: { connectionId: id }, model: 'llama' },
    ]);
    show(organizationScreen(at));
    await screen.findByRole('button', {
      name: fill(words.connections.removeNamed, { name: 'Office' }),
    });
    const model = screen.getAllByLabelText(words.choice.model)[0] as HTMLElement;
    expect(save().disabled).toBe(true);
    fireEvent.change(model, { target: { value: 'other' } });
    expect(save().disabled).toBe(false);
    fireEvent.change(model, { target: { value: 'llama' } });
    expect(save().disabled).toBe(true);
  });

  test('an owner with nothing to choose is told to add a connection above', async () => {
    const at = await organization();
    show(organizationScreen(at));
    await see(words.choice.addAbove);
    expect(screen.queryByText(words.choice.noAccess)).toBeNull();
  });

  test.each([
    ['an organization admin', true, words.choice.addOnOrganization],
    ['a workspace admin only', false, words.choice.noAccess],
  ])('in a workspace, %s is told who connects one', async (_who, organizationAdmin, text) => {
    const at = await organization();
    show(
      <WorkspaceModels
        organizationId={at.organizationId}
        workspace={at.workspace}
        manage
        organizationAdmin={organizationAdmin}
        sourceLink={sourceLink}
      />,
    );
    await see(text);
  });

  test('tasks that differ from the default are the only ones listed beside it', async () => {
    const at = await organization();
    const { id } = await connection(at);
    const scope = { organizationId: at.organizationId };
    const entry = (model: string) => [{ connection: { connectionId: id }, model }];
    await saveChoice(scope, undefined, entry('llama'));
    await saveChoice(scope, 'title', entry('small'));
    show(
      <WorkspaceModels
        organizationId={at.organizationId}
        workspace={at.workspace}
        manage={false}
        sourceLink={sourceLink}
      />,
    );
    await see(`${words.providers.ollama} · small · Office`);
    expect(screen.getByText(words.current.default)).toBeTruthy();
    expect(screen.getByText(words.tasks.title)).toBeTruthy();
    expect(screen.queryByText(words.tasks.analysis)).toBeNull();
    expect(screen.queryByText(words.current.all)).toBeNull();
  });

  test('a saved choice still says so once the screen has read it back', async () => {
    const at = await organization();
    await connection(at);
    show(organizationScreen(at));
    await screen.findByRole('button', {
      name: fill(words.connections.removeNamed, { name: 'Office' }),
    });
    press(fill(words.choice.addModelNamed, { task: words.tasks.default }));
    type(words.choice.model, 'llama');
    press(fill(words.choice.saveNamed, { task: words.tasks.default }));
    // Read back: the connection now says where it is used.
    await see(
      fill(words.connections.usedBy, {
        uses: fill(words.connections.organizationUse, { task: words.tasks.default }),
      }),
    );
    expect(screen.getByText(en.app.saved)).toBeTruthy();
  });
});

describe('roles that may not change settings', () => {
  test.each(['analyst', 'viewer'] as const)(
    'a %s sees the current choice and no controls',
    async (role) => {
      const at = await organization();
      const { id } = await connection(at);
      await saveChoice({ organizationId: at.organizationId }, undefined, [
        { connection: { connectionId: id }, model: 'llama' },
      ]);
      const person = await api.signIn(role);
      const db = api.database.db;
      const [member] = await db
        .insert(organizationMembers)
        .values({ organizationId: at.organizationId, userId: person.userId, role: 'member' })
        .returning();
      if (!member) throw new Error('no member');
      await db.insert(workspaceMembers).values({
        organizationId: at.organizationId,
        workspaceId: at.workspace.id,
        memberId: member.id,
        role,
      });
      show(
        <WorkspaceModels
          organizationId={at.organizationId}
          workspace={at.workspace}
          manage={false}
          sourceLink={sourceLink}
        />,
      );
      await see(words.current.all);
      expect(screen.getAllByText(`${words.providers.ollama} · llama · Office`)).toHaveLength(1);
      await see(words.current.askAdmin);
      for (const kind of ['button', 'combobox', 'textbox'] as const) {
        expect(screen.queryAllByRole(kind)).toHaveLength(0);
      }
      expect(document.body.innerHTML).not.toContain(provider.url);
    },
  );

  test('an organization member has no organization controls', () => {
    show(
      <OrganizationModels
        organizationId="x"
        admin={false}
        workspaces={[]}
        sourceLink={sourceLink}
      />,
    );
    expect(screen.getByRole('heading', { name: en.errors.noPermissionTitle })).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
