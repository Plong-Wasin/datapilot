// What the UI review of the first screens asked for, against the real API.
import './dom';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import {
  createInvitation,
  createOrganization,
  createWorkspace,
  listInvitations,
  listOrganizations,
  listWorkspaces,
  loadActor,
  runSync,
} from '@datapilot/core';
import { unique } from '@datapilot/db/testing';
import type { ReactNode } from 'react';
import { sourcesApi } from '../features/data-sources/api';
import { SourceDetail } from '../features/data-sources/detail';
import { EditSource } from '../features/data-sources/edit';
import { TestOutcome } from '../features/data-sources/test-result';
import { InvitationList, InviteForm } from '../features/invitations/invite';
import { CreateOrganizationForm } from '../features/organizations/forms';
import { fill, I18nProvider, type Language } from '../i18n';
import { en } from '../i18n/en';
import { th } from '../i18n/th';
import { call } from '../lib/api';
import { startApi } from './api';
import { cleanup, fireEvent, render, screen, waitFor } from './dom';

const words = en.dataSources;
let api: Awaited<ReturnType<typeof startApi>>;
let customer: Awaited<ReturnType<typeof createPostgresFixture>>;
let sampleUrl: string | undefined;

beforeAll(async () => {
  customer = await createPostgresFixture();
  api = await startApi({
    allow: ['127.0.0.1/32'],
    sample: () => sampleUrl,
    enqueue: async (syncId, data) => {
      void runSync(data, syncId, { lastAttempt: true });
    },
  });
});
afterEach(() => {
  cleanup();
  sampleUrl = undefined;
});
afterAll(async () => {
  await api?.stop();
  await customer?.drop();
});

const show = (node: ReactNode, language: Language = 'en') =>
  render(<I18nProvider initial={language}>{node}</I18nProvider>);
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const button = (name: string) => screen.queryByRole('button', { name });
const value = (label: string) => (screen.getByLabelText(label) as HTMLSelectElement).value;
const see = (text: string) => screen.findByText(text, { exact: false }, { timeout: 5000 });

async function workspace() {
  const owner = await api.signIn('Owner');
  const { id: organizationId } = await createOrganization(api.database.db, owner.userId, {
    name: 'Acme',
  });
  const actor = () => loadActor(api.database.db, owner.userId, organizationId);
  const made = await createWorkspace(api.database.db, await actor(), { name: 'Sales' });
  return { owner, actor, made, place: { organizationId, workspaceId: made.id } };
}

type Place = Awaited<ReturnType<typeof workspace>>['place'];

/** A saved source with `shop.customers` allowed. */
async function source(place: Place) {
  const { tls, ca, ...connection } = await customer.reader();
  const sources = sourcesApi(place)['data-sources'];
  const input = { ...connection, type: 'postgresql', tls: 'off', name: 'Shop' } as const;
  // `sample` is not part of the input: a client that sends it changes nothing.
  const { id } = await call(
    sources.post({ ...input, modelSharing: 'schema_only', sample: true } as typeof input & {
      modelSharing: 'schema_only';
    }),
  );
  const one = sources({ dataSourceId: id });
  await call(one.test.post());
  await call(one.syncs.post());
  await waitFor(async () => expect((await call(one.syncs.get()))[0]?.status).toBe('succeeded'));
  await call(one['allowed-tables'].put({ tables: [{ schema: 'shop', name: 'customers' }] }));
  return { id, one, password: connection.password };
}

const detail = (place: Place, dataSourceId: string) => (
  <SourceDetail
    {...place}
    dataSourceId={dataSourceId}
    manage
    editLink={<a href="/edit">{words.detail.edit}</a>}
    setupLink={<a href="/setup">{words.detail.finish}</a>}
    onDeleted={() => {}}
  />
);

describe('the sample shop', () => {
  test('a client cannot mark its own data source as the sample', async () => {
    const { place } = await workspace();
    const { one } = await source(place);
    expect((await call(one.get())).sample).toBe(false);
  });

  test('says its data is made up, folds the connection away and offers no edit', async () => {
    const { place } = await workspace();
    const reader = await customer.reader();
    sampleUrl = `postgres://${reader.user}:${reader.password}@${reader.host}:${reader.port}/${reader.database}?sslmode=disable`;
    const { id } = await call(sourcesApi(place)['data-sources'].sample.post());
    show(detail(place, id));
    await see(words.sample.madeUp);
    expect(screen.queryByText(words.form.tlsWarning)).toBeNull();
    const folded = screen.getByText(words.detail.details).closest('details');
    expect(folded?.open).toBe(false);
    expect(folded?.textContent).toContain(reader.user);
    expect(screen.queryByRole('link', { name: words.detail.edit })).toBeNull();
    expect(button(words.detail.delete)).not.toBeNull();
  }, 20_000);
});

describe('inviting from a workspace', () => {
  test('preselects the workspace and Analyst, and says what each role does with data', async () => {
    const { place, made, actor } = await workspace();
    show(
      <InviteForm
        organizationId={place.organizationId}
        actorRole="owner"
        workspaces={[made]}
        onInvited={() => {}}
      />,
    );
    expect(value(en.invitations.workspace)).toBe(made.id);
    expect(value(en.invitations.workspaceRole)).toBe('analyst');
    expect(screen.getByText(en.roleHelp.workspace.analyst)).not.toBeNull();
    for (const help of Object.values(en.roleHelp.workspace)) expect(help).toContain('data');

    const email = `${unique('guest')}@test.local`;
    type(en.invitations.email, email);
    press(en.invitations.send);
    const link = await screen.findByLabelText(en.invitations.link);
    await waitFor(() => expect(document.activeElement === link).toBe(true));
    const [invited] = await listInvitations(api.database.db, await actor());
    expect(invited).toMatchObject({ email, workspaceRole: 'analyst' });
  });

  test('revoking in Thai names the address and cannot be mistaken for cancelling', async () => {
    const { place, actor } = await workspace();
    const email = `${unique('guest')}@test.local`;
    await createInvitation(api.database.db, await actor(), { email, role: 'member' });
    const invitations = await listInvitations(api.database.db, await actor());
    show(
      <InvitationList
        organizationId={place.organizationId}
        invitations={invitations}
        workspaces={[]}
        onChanged={() => {}}
      />,
      'th',
    );
    press(fill(th.invitations.revokeNamed, { email }));
    expect(screen.getByRole('group').textContent).toContain(email);
    expect(document.activeElement?.textContent).toBe('เก็บไว้');
    expect(button(th.invitations.revokeConfirm)).not.toBeNull();
    expect(button(th.app.cancel)).toBeNull();
  });
});

describe('creating an organization', () => {
  async function submit() {
    let done: unknown[] | undefined;
    const owner = await api.signIn('Founder');
    show(<CreateOrganizationForm onCreated={(...ids) => (done = ids)} />);
    type(en.organizations.name, 'Acme');
    expect(value(en.organizations.firstWorkspace)).toBe('General');
    press(en.organizations.create);
    await waitFor(() => expect(done).toBeDefined());
    const [organizationId, workspaceId] = done as unknown as [string, string];
    const actor = await loadActor(api.database.db, owner.userId, organizationId);
    const workspaces = await listWorkspaces(api.database.db, actor);
    return { owner, workspaceId, workspaces };
  }

  test('makes its first workspace too', async () => {
    const { workspaceId, workspaces } = await submit();
    expect(workspaces.map((each) => [each.id, each.name])).toEqual([
      [workspaceId as string, 'General'],
    ]);
  });

  test('keeps the organization when the workspace cannot be made', async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith('/workspaces')) throw new TypeError('down');
      return real(input, init);
    }) as typeof fetch;
    try {
      const { owner, workspaceId, workspaces } = await submit();
      expect(workspaceId).toBeUndefined();
      expect(workspaces).toEqual([]);
      expect(await listOrganizations(api.database.db, owner.userId)).toHaveLength(1);
    } finally {
      globalThis.fetch = real;
    }
  });

  test('prefills the workspace name in Thai', async () => {
    show(<CreateOrganizationForm onCreated={() => {}} />, 'th');
    expect(value(th.organizations.firstWorkspace)).toBe('ทั่วไป');
  });
});

describe('editing a data source', () => {
  async function edit() {
    const { place } = await workspace();
    const { id, one, password } = await source(place);
    let saved = false;
    show(
      <EditSource
        {...place}
        dataSourceId={id}
        cancelLink={<a href="/view">{en.app.cancel}</a>}
        onSaved={() => (saved = true)}
      />,
    );
    await screen.findByLabelText(words.form.host);
    return { one, password, saved: () => saved };
  }
  const question = fill(words.detail.moveConsequence, { name: 'Shop', count: '1' });

  test('has Cancel beside Save, and asks nothing when no table is lost', async () => {
    const { saved } = await edit();
    expect(screen.getByRole('link', { name: en.app.cancel })).not.toBeNull();
    type(words.form.name, 'Renamed');
    press(en.app.save);
    await waitFor(() => expect(saved()).toBe(true));
    expect(screen.queryByText(question)).toBeNull();
  });

  test('confirms at Save before another database clears the allowed tables', async () => {
    const { one, password, saved } = await edit();
    type(words.form.host, 'localhost');
    type(words.form.password, password);
    // A button drawn disabled for a moment loses the press made on it: it is never drawn so.
    const disabled: boolean[] = [];
    const watch = new MutationObserver(() => {
      const found = screen.queryByRole('button', { name: words.detail.moveConfirm });
      if (found) disabled.push((found as HTMLButtonElement).disabled);
    });
    watch.observe(document.body, { subtree: true, childList: true, attributes: true });
    press(en.app.save);
    await see(question);
    watch.disconnect();
    expect(disabled.length).toBeGreaterThan(0);
    expect(disabled).not.toContain(true);
    // The focus moves in an effect, after the question is drawn.
    await waitFor(() => expect(document.activeElement?.textContent).toBe(en.app.cancel));
    press(en.app.cancel);
    expect((await call(one['allowed-tables'].get())).length).toBe(1);

    press(en.app.save);
    await see(question);
    press(words.detail.moveConfirm);
    await waitFor(() => expect(saved()).toBe(true));
    expect(await call(one['allowed-tables'].get())).toEqual([]);
  });
});

test('a refused address asks for the administrator and folds the variable away', () => {
  show(
    <TestOutcome
      result={{ ok: false, code: 'address_refused', message: '' }}
      type="postgresql"
      database="shop"
    />,
  );
  const reason = screen.getByText(words.reasons.address_refused);
  expect(reason.textContent).not.toContain('DATASOURCE');
  expect(reason.textContent).toContain('system administrator');
  const folded = screen.getByText(words.addressVariable).closest('details');
  expect(folded?.open).toBe(false);
});
