// The data source screens against the real API and a throwaway customer database.
import './dom';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import type { ConnectorSettings } from '@datapilot/connectors';
import { createConnector } from '@datapilot/connectors';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import { createSqlServerFixture } from '@datapilot/connectors/testing/sqlserver';
import { ORGANIZATION_ROLES, WORKSPACE_ROLES } from '@datapilot/contracts';
import { can, createOrganization, createWorkspace, loadActor, runSync } from '@datapilot/core';
import { organizationMembers, workspaceMembers } from '@datapilot/db';
import type { ReactNode } from 'react';
import { cannotReadData, sourceAccess } from '../features/data-sources/access';
import { sourcesApi } from '../features/data-sources/api';
import { ConnectSource } from '../features/data-sources/connect';
import { SourceDetail } from '../features/data-sources/detail';
import { SourceList } from '../features/data-sources/overview';
import { grantedSchemas, readOnlySql } from '../features/data-sources/readonly-sql';
import { SampleOffer } from '../features/data-sources/sample';
import { SetupSource } from '../features/data-sources/setup';
import { I18nProvider } from '../i18n';
import { en } from '../i18n/en';
import { call } from '../lib/api';
import { startApi } from './api';
import { cleanup, fireEvent, render, screen, waitFor } from './dom';

const words = en.dataSources;
let api: Awaited<ReturnType<typeof startApi>>;
let customer: Awaited<ReturnType<typeof createPostgresFixture>>;
/** A test holds the worker here to look at a sync that is under way. */
let held = Promise.resolve();
/** What the worker finds when it runs a sync: a test turns this off to make one fail. */
let reachable = true;
/** What the queue does with a sync before it takes it: a test has it refuse one. */
let queue = async () => {};
let sampleUrl: string | undefined;

beforeAll(async () => {
  customer = await createPostgresFixture();
  api = await startApi({
    allow: ['127.0.0.1/32'],
    limits: { maxRows: 1 },
    enqueue: async (syncId, data) => {
      await queue();
      const network = reachable ? data.network : async () => ({ allow: [] });
      const run = () => runSync({ ...data, network }, syncId, { lastAttempt: true });
      void held.then(run);
    },
    sample: () => sampleUrl,
  });
});
afterEach(() => {
  cleanup();
  reachable = true;
  queue = async () => {};
  held = Promise.resolve();
  sampleUrl = undefined;
});
afterAll(async () => {
  await api?.stop();
  await customer?.drop();
});

/** The fixture drops only the logins it made itself. */
async function dropLogin(name: string) {
  const fixture = await createSqlServerFixture();
  await fixture.onServer(`if suser_id('${name}') is not null drop login ${name}`);
  await fixture.drop();
}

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
  await waitFor(async () => expect((await call(one.syncs.get()))[0]?.status).toBe('succeeded'));
  await call(one['allowed-tables'].put({ tables: [{ schema: 'shop', name: 'customers' }] }));
  return id;
}

/** A saved data source whose schema was never read. */
async function unsynced(settings?: ConnectorSettings) {
  const { place } = await workspace();
  const { tls, ca, ...connection } = settings ?? (await customer.reader());
  const { id } = await call(
    sourcesApi(place)['data-sources'].post({
      ...connection,
      type: 'postgresql',
      tls: 'off',
      name: 'Shop',
      modelSharing: 'schema_only',
    }),
  );
  return { place, id };
}

/** Lets one reload of the syncs fail, counted from the next sync that is asked for. */
function failReload(failing: number) {
  const fetch = globalThis.fetch;
  let asked = false;
  let reloads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (url.endsWith('/syncs') && method === 'POST') {
      const answer = await fetch(input, init);
      asked = true;
      return answer;
    }
    if (asked && url.endsWith('/syncs')) {
      reloads += 1;
      if (reloads === failing) throw new TypeError('network blip');
    }
    return fetch(input, init);
  }) as typeof globalThis.fetch;
  return {
    reloads: () => reloads,
    restore: () => {
      globalThis.fetch = fetch;
    },
  };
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

  test('the suggested SQL covers schemas outside public, and its user reads but cannot write', async () => {
    await customer.admin.query(`
      create schema "Sales Data";
      create table "Sales Data".deals (id int);
      insert into "Sales Data".deals values (7);
    `);
    const writer = await customer.login(['grant insert on shop.customers to {role}']);
    const { place } = await workspace();
    const { tls, ca, ...settings } = customer.settings;
    const test = async (user: string, password: string) => {
      const result = await call(
        sourcesApi(place)['data-sources'].test.post({
          ...settings,
          user,
          password,
          type: 'postgresql',
          tls: 'off',
        }),
      );
      if (!result.ok) throw new Error(result.code);
      return result;
    };
    const found = await test(writer.user, writer.password);
    const granted = grantedSchemas([], found.writePrivileges);
    expect(granted).toEqual({ schemas: ['shop'], source: 'findings' });

    // As after a sync, when every schema is known.
    const { schemas } = grantedSchemas(['shop', 'Sales Data'], found.writePrivileges);
    const user = `${customer.name}_ro`;
    await customer.admin.query(
      readOnlySql('postgresql', customer.name, schemas)
        .replace("'<choose a password>'", "'Reader_pass1'")
        .replaceAll('datapilot_reader', user),
    );
    try {
      expect((await test(user, 'Reader_pass1')).writePrivileges).toEqual([]);
      const connector = createConnector(
        'postgresql',
        { ...customer.settings, user, password: 'Reader_pass1' },
        { network: { allow: ['127.0.0.1/32'] } },
      );
      try {
        const read = await connector.runQuery(
          'SELECT (SELECT count(*) FROM shop.customers), id FROM "Sales Data".deals',
        );
        expect(read.rows).toHaveLength(1);
      } finally {
        await connector.close();
      }
    } finally {
      await customer.admin.query(`drop owned by ${user}; drop role ${user}`);
      await customer.admin.query('drop schema "Sales Data" cascade');
    }
  });

  test('a schema is read from a finding however the database quoted it', () => {
    const findings = [
      { kind: 'table_grant', object: '"My.Schema ""x""".orders' },
      { kind: 'schema_create', object: 'reports' },
      { kind: 'database_create', object: 'shop_db' },
      { kind: 'superuser', object: null },
    ];
    expect(grantedSchemas([], findings).schemas).toEqual(['My.Schema "x"', 'reports']);
    expect(grantedSchemas()).toEqual({ schemas: ['public'], source: 'unknown' });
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
    await see(words.query.truncated.replace('{shown}', '1'));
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
          sourceLink={(_, row) => <a href="/source">{row}</a>}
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
        sourceLink={(_, row) => row}
      />,
    );
    await see(words.emptyOther);
    await see('Ada (ada@test.local)');
    expect(screen.queryByRole('link', { name: words.connect })).toBeNull();
  });
});

describe('the workspace notice about reading data', () => {
  test('shows to exactly those the access rules keep from the data', () => {
    for (const organizationRole of ORGANIZATION_ROLES) {
      for (const role of [undefined, ...WORKSPACE_ROLES]) {
        const actor = {
          userId: 'u',
          organizationId: 'o',
          memberId: 'm',
          organizationRole,
          workspaceRoles: new Map(role ? [['w', role]] : []),
        };
        // The notice is for someone who manages the workspace by organization role only.
        const managesByRole = organizationRole !== 'member' && !role;
        const reads = can(actor, 'query.run', { organizationId: 'o', workspaceId: 'w' });
        expect(cannotReadData(organizationRole, role)).toBe(managesByRole && !reads);
      }
    }
    expect(cannotReadData('owner')).toBe(false);
    expect(cannotReadData('admin')).toBe(true);
  });
});

test('the SQL Server read-only SQL reads a table outside dbo and can write nothing', async () => {
  const fixture = await createSqlServerFixture();
  const login = `${fixture.name}_ro`;
  try {
    const script = readOnlySql('sqlserver', fixture.name)
      .replace("'<choose a password>'", "'Reader_pass1'")
      .replaceAll('datapilot_reader', login);
    await fixture.onServer(`${script}\nUSE master;`);
    const connector = createConnector(
      'sqlserver',
      { ...fixture.settings, user: login, password: 'Reader_pass1' },
      { network: { allow: ['127.0.0.1/32'] } },
    );
    try {
      const report = await connector.testConnection();
      expect(report.writePrivileges).toEqual([]);
      const read = await connector.runQuery('SELECT name FROM shop.customers ORDER BY id');
      expect(read.rows).toEqual([['Ann'], ['Bo']]);
    } finally {
      await connector.close();
    }
  } finally {
    await fixture.drop();
    await dropLogin(login);
  }
}, 60_000);

describe('the sample shop', () => {
  test('is offered only when the server has one', async () => {
    const { place } = await workspace();
    const { container } = show(<SampleOffer {...place} onOpened={() => {}} />);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(container.textContent).toBe('');
  });

  test('one click connects it, and says what a model may see', async () => {
    const { place } = await workspace();
    const reader = await customer.reader();
    sampleUrl = `postgres://${reader.user}:${reader.password}@${reader.host}:${reader.port}/${reader.database}?sslmode=disable`;
    let opened: [string, boolean] | undefined;
    show(<SampleOffer {...place} onOpened={(id, ready) => (opened = [id, ready])} />);
    await see(words.sample.sharing);
    press(words.sample.try);
    await waitFor(() => expect(opened?.[1]).toBe(true), { timeout: 10_000 });
    const tables = await call(
      sourcesApi(place)
        ['data-sources']({ dataSourceId: opened?.[0] ?? '' })
        ['allowed-tables'].get(),
    );
    expect(tables).toHaveLength(3);
  }, 20_000);
});

test('a sync the server refused stays refused on screen, and trying again asks for a new one', async () => {
  const { place, id } = await unsynced();
  // Slower than several turns of the poll: the screen may not learn of the refusal from it.
  queue = () => new Promise((_, reject) => setTimeout(() => reject(new Error('no queue')), 300));
  show(setup(place, id, () => {}));
  await screen.findByRole('button', { name: en.app.retry }, { timeout: 5000 });
  expect(screen.queryByText(words.setup.syncFailed)).toBeNull();
  expect(screen.queryByText(words.setup.syncing)).toBeNull();
  queue = async () => {};
  press(en.app.retry);
  await see(words.tables.legend);
}, 20_000);

test('a failed sync is read again, though that is refused and then its first reload fails', async () => {
  const { place, id } = await unsynced();
  reachable = false;
  show(setup(place, id, () => {}));
  await see(words.setup.syncFailed);
  reachable = true;
  queue = async () => {
    throw new Error('no queue');
  };
  press(words.setup.retrySync);
  await screen.findByRole('button', { name: en.app.retry }, { timeout: 5000 });
  queue = async () => {};
  const { reloads, restore } = failReload(1);
  try {
    press(en.app.retry);
    await see(words.tables.legend);
    expect(reloads()).toBeGreaterThan(1);
  } finally {
    restore();
  }
}, 20_000);

test('a refused test of the connection is asked for again, not the sync', async () => {
  const { place, id } = await unsynced();
  const fetch = globalThis.fetch;
  let tests = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input instanceof Request ? input.url : input).endsWith('/test')) {
      tests += 1;
      if (tests === 1) throw new TypeError('network blip');
    }
    return fetch(input, init);
  }) as typeof globalThis.fetch;
  try {
    show(setup(place, id, () => {}));
    await screen.findByRole('button', { name: en.app.retry }, { timeout: 5000 });
    press(en.app.retry);
    await see(words.tables.legend);
    expect(tests).toBe(2);
  } finally {
    globalThis.fetch = fetch;
  }
}, 20_000);

test('testing again after the first sync was lost on the network goes on to read the schema', async () => {
  const writer = await customer.login(['grant insert on shop.customers to {role}']);
  const { place, id } = await unsynced(writer);
  const fetch = globalThis.fetch;
  let lost = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { method, url } = new Request(input, init);
    if (!lost && method === 'POST' && url.endsWith('/syncs')) {
      lost = true;
      throw new TypeError('network blip');
    }
    return fetch(input, init);
  }) as typeof globalThis.fetch;
  try {
    show(setup(place, id, () => {}));
    await screen.findByRole('button', { name: en.app.retry });
    press(words.setup.testAgain);
    await see(words.tables.legend);
  } finally {
    globalThis.fetch = fetch;
  }
}, 20_000);

test('a sync that someone else started first is watched instead of refused', async () => {
  const { place, id } = await unsynced();
  const one = sourcesApi(place)['data-sources']({ dataSourceId: id });
  reachable = false;
  show(setup(place, id, () => {}));
  await see(words.setup.syncFailed);
  reachable = true;
  let release = () => {};
  held = new Promise((resolve) => {
    release = resolve;
  });
  await call(one.syncs.post());
  press(words.setup.retrySync);
  await see(words.setup.syncing);
  expect(button(en.app.retry)).toBeNull();
  release();
  await see(words.tables.legend);
}, 20_000);

test('a first sync that someone else was quicker to start is watched through a failed reload', async () => {
  const { place, id } = await unsynced();
  const one = sourcesApi(place)['data-sources']({ dataSourceId: id });
  const fetch = globalThis.fetch;
  let started = false;
  let failed = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (url.endsWith('/syncs') && method === 'POST' && !started) {
      started = true;
      await call(one.syncs.post());
    } else if (url.endsWith('/syncs') && method === 'GET' && started && !failed) {
      failed = true;
      throw new TypeError('network blip');
    }
    return fetch(input, init);
  }) as typeof globalThis.fetch;
  let release = () => {};
  held = new Promise((resolve) => {
    release = resolve;
  });
  try {
    show(setup(place, id, () => {}));
    await waitFor(() => expect(failed).toBe(true), { timeout: 5000 });
    release();
    await see(words.tables.legend);
  } finally {
    globalThis.fetch = fetch;
  }
}, 20_000);

test('losing access ends the watching', async () => {
  const { place, id } = await unsynced();
  held = new Promise(() => {});
  show(setup(place, id, () => {}));
  // The words stand there before the sync is asked for: access goes only after it was taken.
  const one = sourcesApi(place)['data-sources']({ dataSourceId: id });
  await waitFor(async () => expect(await call(one.syncs.get())).toHaveLength(1), { timeout: 5000 });
  await see(words.setup.syncing);
  const fetch = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = (async () => {
    asked += 1;
    return Response.json({ error: { code: 'FORBIDDEN', message: 'No' } }, { status: 403 });
  }) as unknown as typeof globalThis.fetch;
  try {
    await waitFor(() => expect(asked).toBeGreaterThan(0));
    await waitFor(() => expect(screen.queryByText(words.setup.syncing) === null).toBe(true));
    const then = asked;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(asked).toBe(then);
  } finally {
    globalThis.fetch = fetch;
  }
}, 20_000);

// The reload that fails is the first one after the sync was asked for, or one of the poll's.
test.each([
  ['the first reload', 1],
  ['a later one', 3],
])(
  'a sync being watched survives one failure: %s',
  async (_, failing) => {
    const { place, id } = await unsynced();
    let release = () => {};
    held = new Promise((resolve) => {
      release = resolve;
    });
    const { reloads, restore } = failReload(failing);
    try {
      show(setup(place, id, () => {}));
      // The poll carries on after the failure.
      await waitFor(() => expect(reloads()).toBeGreaterThan(failing), { timeout: 5000 });
      expect(screen.queryByText(en.errors.network)).toBeNull();
      await see(words.setup.syncing);
      release();
      await see(words.tables.legend);
    } finally {
      restore();
    }
  },
  20_000,
);
