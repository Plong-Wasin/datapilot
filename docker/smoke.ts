// Drives the running stack through the web container, as a browser would.
//   bun docker/smoke.ts            signs up, connects the sample and proves the refusals
//   bun docker/smoke.ts --verify   signs in again and finds the same data, for after a restart
// Reads APP_URL/WEB_PORT and SAMPLE_DB_PASSWORD from .env. COMPOSE_PROJECT_NAME picks the stack.
import { $ } from 'bun';

const root = new URL('..', import.meta.url).pathname;
const verify = process.argv.includes('--verify');
const origin = process.env.APP_URL ?? `http://localhost:${process.env.WEB_PORT ?? 3001}`;
const account = {
  email: 'smoke@datapilot.test',
  password: 'smoke-test-password',
  name: 'Smoke',
};
let cookie = '';

function check(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(`FAIL ${what}`);
  console.log(`ok   ${what}`);
}

async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(new URL(path, origin), {
    method,
    headers: { origin, cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = response.headers.getSetCookie();
  if (set.length > 0) cookie = set.map((line) => line.split(';')[0]).join('; ');
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text}`);
  return JSON.parse(text) as T;
}

check((await fetch(new URL('/sign-up', origin))).ok, 'the web container serves the app');
await call('POST', `/api/auth/${verify ? 'sign-in' : 'sign-up'}/email`, account);
check(cookie.includes('session_token'), `${verify ? 'sign-in' : 'sign-up'} through the web server`);

const organization = verify
  ? (await call('GET', '/api/organizations'))[0]
  : await call('POST', '/api/organizations', { name: 'Smoke' });
const workspaces = `/api/organizations/${organization.id}/workspaces`;
const workspace = verify
  ? (await call('GET', workspaces))[0]
  : await call('POST', workspaces, { name: 'Smoke' });
const sources = `${workspaces}/${workspace.id}/data-sources`;

const sample = {
  type: 'postgresql',
  host: 'sample-db',
  port: 5432,
  database: 'shop',
  user: 'shop_reader',
  password: process.env.SAMPLE_DB_PASSWORD,
  // The sample database has no certificate. It is on a network with no way out.
  tls: 'off',
};

const source = verify
  ? (await call('GET', sources))[0]
  : await call('POST', sources, { ...sample, name: 'Sample shop', modelSharing: 'schema_only' });
check(source?.id, 'the sample data source is saved');

const tested = await call('POST', `${sources}/${source.id}/test`);
check(
  tested.ok && tested.canWrite === false,
  'the sample connects and its credential cannot write',
);

if (!verify) {
  await call('POST', `${sources}/${source.id}/syncs`);
  let status = '';
  for (let i = 0; i < 60 && !['succeeded', 'failed'].includes(status); i++) {
    await Bun.sleep(1000);
    status = (await call('GET', `${sources}/${source.id}/syncs`))[0].status;
  }
  check(status === 'succeeded', `the worker synced the sample schema (${status})`);
  await call('PUT', `${sources}/${source.id}/allowed-tables`, {
    tables: [{ schema: 'shop', name: 'orders' }],
  });
}

const run = await call('POST', `${sources}/${source.id}/queries`, {
  sql: 'select count(*) as orders from shop.orders',
});
check(run.resultId, `the query succeeded (${run.error?.code ?? 'no error'})`);
const result = await call('GET', `${workspaces}/${workspace.id}/query-results/${run.resultId}`);
check(String(result.rows[0][0]) === '2200', 'a query reads the sample orders');

// DataPilot's own services, by name and by every address they have.
const resolve = `const { lookup } = await import('node:dns/promises');
const found = {};
for (const host of ['postgres', 'redis', 'sql-parser'])
  found[host] = (await lookup(host, { all: true })).map((a) => a.address);
console.log(JSON.stringify(found));`;
const own: Record<string, string[]> = await $`docker compose exec -T api bun -e ${resolve}`
  .cwd(root)
  .json();
const ports: Record<string, number> = { postgres: 5432, redis: 6379, 'sql-parser': 8080 };
for (const [service, addresses] of Object.entries(own)) {
  for (const host of [service, ...addresses]) {
    const refused = await call('POST', `${sources}/test`, {
      ...sample,
      host,
      port: ports[service],
    });
    check(refused.code === 'address_refused', `${service} is refused as a data source (${host})`);
  }
}
console.log('Smoke passed');
