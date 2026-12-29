// The data source screens against the real API and a throwaway customer database.
import './dom';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import type { ConnectorSettings } from '@datapilot/connectors';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import { createOrganization, createWorkspace, loadActor, runSync } from '@datapilot/core';
import { organizationMembers, workspaceMembers } from '@datapilot/db';
import type { ReactNode } from 'react';
import { sourceAccess } from '../features/data-sources/access';
import { sourcesApi } from '../features/data-sources/api';
import { ConnectSource } from '../features/data-sources/connect';
import { SourceDetail } from '../features/data-sources/detail';
import { SourceList } from '../features/data-sources/overview';
import { readOnlySql } from '../features/data-sources/readonly-sql';
import { SetupSource } from '../features/data-sources/setup';
import { I18nProvider } from '../i18n';
import { en } from '../i18n/en';
import { call } from '../lib/api';
import { startApi } from './api';
import { cleanup, fireEvent, render, screen, waitFor } from './dom';

const words = en.dataSources;
let api: Awaited<ReturnType<typeof startApi>>;
let customer: Awaited<ReturnType<typeof createPostgresFixture>>;
/** What the worker finds when it runs a sync: a test turns this off to make one fail. */
let reachable = true;

beforeAll(async () => {
  customer = await createPostgresFixture();
  api = await startApi({
    allow: ['127.0.0.1/32'],
    limits: { maxRows: 1 },
    enqueue: async (syncId, data) => {
      const network = reachable ? data.network : async () => ({ allow: [] });
      await runSync({ ...data, network }, syncId, { lastAttempt: true });
    },
  });
});
afterEach(() => {
  cleanup();
  reachable = true;
});
afterAll(async () => {
  await api?.stop();
  await customer?.drop();
});

const show = (node: ReactNode) => render(<I18nProvider initial="en">{node}</I18nProvider>);
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const button = (name: string) => screen.queryByRole('button', { name });
const see = (text: string) => screen.findByText(text, { exact: false }, { timeout: 5000 });

async function workspace() {
  const owner = await api.signIn('Owner');
  const { id: organizationId } = await createOrganization(api.database.db, owner.userId, {
    name: 'Acme',
  });
  const actor = await loadActor(api.database.db, owner.userId, organizationId);
  const { id: workspaceId } = await createWorkspace(api.database.db, actor, { name: 'Sales' });
  return { owner, place: { organizationId, workspaceId } };
}

type Place = Awaited<ReturnType<typeof workspace>>['place'];

/** Saves a data source, syncs it, and allows `shop.customers`. */
async function source(place: Place, settings?: ConnectorSettings) {
  const { tls, ca, ...connection } = settings ?? (await customer.reader());
  const sources = sourcesApi(place)['data-sources'];
  const { id } = await call(
    sources.post({
      ...connection,
      type: 'postgresql',
      tls: 'off',
      name: 'Shop',
      modelSharing: 'schema_only',
    }),
  );
  const one = sources({ dataSourceId: id });
  await call(one.test.post());
  await call(one.syncs.post());
  await call(one['allowed-tables'].put({ tables: [{ schema: 'shop', name: 'customers' }] }));
  return id;
}

async function enterDetails(settings: ConnectorSettings) {
  press(words.form.next);
  type(words.form.name, 'Shop');
  type(words.form.host, settings.host);
  type(words.form.port, String(settings.port));
  type(words.form.database, settings.database);
  type(words.form.user, settings.user);
  type(words.form.password, settings.password);
  type(words.form.tls, 'off');
  press(words.form.test);
}

const detail = (place: Place, dataSourceId: string, manage = true) => (
  <SourceDetail
    {...place}
    dataSourceId={dataSourceId}
    manage={manage}
    editLink={<a href="/edit">{words.detail.edit}</a>}
    setupLink={<a href="/setup">{words.detail.finish}</a>}
    onDeleted={() => {}}
  />
);

const setup = (place: Place, dataSourceId: string, onSaved: (count: number) => void) => (
  <SetupSource
    {...place}
    dataSourceId={dataSourceId}
    editLink={<a href="/edit">{words.setup.editConnection}</a>}
    onSaved={onSaved}
    pollMs={50}
  />
);

describe('connecting', () => {
  test('a failed test says what to check, and offers no way to save', async () => {
    const { place } = await workspace();
    show(<ConnectSource {...place} onSaved={() => {}} />);
    await enterDetails({ ...(await customer.reader()), password: 'wrong' });
    await see(words.result.failed);
    await see(words.reasons.auth_failed);
    expect(button(words.form.next)).toBeNull();
    expect(button(words.result.writableAnyway)).toBeNull();
  });

  test('a write-capable credential shows the SQL for a read-only user', async () => {
    const { place } = await workspace();
    const writer = await customer.login(['grant insert on shop.customers to {role}']);
    show(<ConnectSource {...place} onSaved={() => {}} />);
    await enterDetails(writer);
    await see(words.result.writable);
    await see(words.result.writableHelp);
    await see(`GRANT CONNECT ON DATABASE "${writer.database}" TO datapilot_reader;`);
    expect(button(words.result.writableAnyway)).not.toBeNull();
  });

  test('saves only after the person chooses what a model may see, then syncs and lists tables', async () => {
    const { place } = await workspace();
    let saved = '';
    show(<ConnectSource {...place} onSaved={(id) => (saved = id)} />);
    await enterDetails(await customer.reader());
    fireEvent.click(await screen.findByRole('button', { name: words.form.next }));
    press(words.form.save);
    await see(words.sharing.required);
    fireEvent.click(screen.getByLabelText(words.sharing.schema_only));
    press(words.form.save);
    await waitFor(() => expect(saved).not.toBe(''));
    cleanup();

    let allowed = -1;
    show(setup(place, saved, (count) => (allowed = count)));
    await see(words.tables.legend);
    await see(words.tables.viewNote);
    fireEvent.click(screen.getByLabelText('Allow shop.orders'));
    press(words.tables.save);
    await waitFor(() => expect(allowed).toBe(1));
  });

  test('the suggested SQL makes a user that cannot write', async () => {
    const sql = readOnlySql('postgresql', customer.name)
      .replace("'<choose a password>'", "'Reader_pass1'")
      .replaceAll('datapilot_reader', `${customer.name}_ro`)
      .replaceAll('SCHEMA public', 'SCHEMA shop');
    await customer.admin.query(sql);
    try {
      const { place } = await workspace();
      const { tls, ca, ...settings } = customer.settings;
      const result = await call(
        sourcesApi(place)['data-sources'].test.post({
          ...settings,
          user: `${customer.name}_ro`,
          password: 'Reader_pass1',
          type: 'postgresql',
          tls: 'off',
        }),
      );
      expect(result).toMatchObject({ ok: true, canWrite: false });
    } finally {
      await customer.admin.query(
        `drop owned by ${customer.name}_ro; drop role ${customer.name}_ro`,
      );
    }
  });
});

describe('a data source', () => {
  test('a failed schema sync shows the reason, and can be run again', async () => {
    const { place } = await workspace();
    const { tls, ca, ...connection } = await customer.reader();
    const { id } = await call(
      sourcesApi(place)['data-sources'].post({
        ...connection,
        type: 'postgresql',
        tls: 'off',
        name: 'Shop',
        modelSharing: 'schema_only',
      }),
    );
    reachable = false;
    show(setup(place, id, () => {}));
    await see(words.setup.syncFailed);
    await see(words.reasons.address_refused);
    reachable = true;
    press(words.setup.retrySync);
    await see(words.tables.legend);
  });

  test('a refused query keeps the SQL and shows the reason', async () => {
    const { place } = await workspace();
    show(detail(place, await source(place)));
    await see(words.query.help);
    type(words.query.sql, 'SELECT * FROM shop.orders');
    press(words.query.run);
    await see('"shop.orders" is not an allowed table.');
    await see(words.query.refused);
    await see(words.query.ran);
  });

  test('a truncated result says it was cut off', async () => {
    const { place } = await workspace();
    show(detail(place, await source(place)));
    await see(words.query.help);
    type(words.query.sql, 'SELECT name FROM shop.customers ORDER BY id');
    press(words.query.run);
    await see(words.query.truncated);
    expect(screen.getByRole('cell', { name: 'Ann' })).not.toBeNull();
    expect(screen.queryByRole('cell', { name: 'Bo' })).toBeNull();
  });

  test('an analyst sees the source and its tables, but no way to edit it', async () => {
    const { place } = await workspace();
    const id = await source(place);
    const analyst = await api.signIn('Analyst');
    const [member] = await api.database.db
      .insert(organizationMembers)
      .values({ organizationId: place.organizationId, userId: analyst.userId, role: 'member' })
      .returning();
    if (!member) throw new Error('no member');
    await api.database.db
      .insert(workspaceMembers)
      .values({ ...place, memberId: member.id, role: 'analyst' });
    const access = sourceAccess('member', 'analyst');
    expect(access).toEqual({ manage: false, query: true });

    show(
      <>
        <SourceList
          {...place}
          {...access}
          owners={[]}
          connectLink={<a href="/new">{words.connect}</a>}
          sourceLink={(_, name) => <a href="/source">{name}</a>}
        />
        {detail(place, id, access.manage)}
      </>,
    );
    await see(words.query.help);
    await see('customers');
    expect(screen.getAllByText('Shop').length).toBeGreaterThan(0);
    for (const name of [words.detail.test, words.detail.sync, words.detail.delete]) {
      expect(button(name)).toBeNull();
    }
    expect(button(words.tables.change)).toBeNull();
    for (const name of [words.connect, words.detail.edit, words.detail.finish]) {
      expect(screen.queryByRole('link', { name })).toBeNull();
    }
    // Nothing about the connection either.
    expect(screen.queryByText(words.detail.connection)).toBeNull();
    expect(screen.queryByText(words.history.title)).toBeNull();
  });

  test('an empty workspace tells someone who cannot connect whom to ask', async () => {
    const { place } = await workspace();
    show(
      <SourceList
        {...place}
        manage={false}
        query
        owners={[{ name: 'Ada', email: 'ada@test.local' }]}
        connectLink={<a href="/new">{words.connect}</a>}
        sourceLink={(_, name) => name}
      />,
    );
    await see(words.emptyOther);
    await see('Ada (ada@test.local)');
    expect(screen.queryByRole('link', { name: words.connect })).toBeNull();
  });
});
