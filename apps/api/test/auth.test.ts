import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createTestDatabase, type TestDatabase, unique } from '@datapilot/db/testing';
import { createAuth } from '../src/auth/index.ts';
import { APP_URL, testApi } from './api.ts';

let database: TestDatabase;
let api: ReturnType<typeof testApi>;
beforeAll(async () => {
  database = await createTestDatabase();
  api = testApi(database);
});
afterAll(() => database?.drop());

const password = 'correct-horse-battery';
const origin = { origin: APP_URL };

describe('authentication', () => {
  test('signs up, keeps the session in the database, and signs out', async () => {
    const email = `${unique('new')}@test.local`;
    const signedUp = await api.send('POST', '/api/auth/sign-up/email', {
      body: { email, password, name: 'New' },
      headers: origin,
    });
    expect(signedUp.status).toBe(200);
    const [header = ''] = signedUp.headers.getSetCookie();
    expect(header).toContain('HttpOnly');
    expect(header).toContain('SameSite=Lax');
    const cookie = header.split(';')[0] ?? '';
    expect((await api.send('GET', '/api/organizations', { cookie })).status).toBe(200);

    const out = await api.send('POST', '/api/auth/sign-out', {
      cookie,
      body: {},
      headers: origin,
    });
    expect(out.status).toBe(200);
    expect((await api.send('GET', '/api/organizations', { cookie })).status).toBe(401);
  });

  test('marks cookies secure in production', async () => {
    const auth = createAuth({
      db: database.db,
      secret: 'a-secret-that-is-only-for-tests-0123456789',
      appUrl: APP_URL,
      production: true,
    });
    const { headers } = await auth.api.signUpEmail({
      body: { email: `${unique('secure')}@test.local`, password, name: 'Secure' },
      returnHeaders: true,
    });
    expect(headers.getSetCookie()[0]).toContain('Secure');
  });

  test('limits repeated sign-in attempts, whatever address the client claims', async () => {
    const { email } = await api.signUp();
    const attempt = (claimed: string) =>
      api.send('POST', '/api/auth/sign-in/email', {
        body: { email, password: 'wrong-password-here' },
        headers: { ...origin, 'x-forwarded-for': claimed },
      });
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await attempt(`203.0.113.${i}`)).status);
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429]);
  });

  test('refuses a write sent from another site', async () => {
    const { cookie } = await api.signUp();
    const headers = { origin: 'http://evil.test' };
    const create = await api.send('POST', '/api/organizations', {
      cookie,
      body: { name: 'Planted' },
      headers,
    });
    expect(create.status).toBe(403);
    const signOut = await api.send('POST', '/api/auth/sign-out', { cookie, body: {}, headers });
    expect(signOut.status).toBe(403);
  });

  test('asks a visitor without a session to sign in', async () => {
    const response = await api.send('GET', '/api/organizations');
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });
  });
});

describe('names', () => {
  const signUp = (name: string) => {
    const email = `${unique('named')}@test.local`;
    return api.send('POST', '/api/auth/sign-up/email', {
      body: { email, password, name },
      headers: origin,
    });
  };

  test('a name of only spaces is refused at sign-up, and so is one over 100 characters', async () => {
    const blank = await signUp('   ');
    expect(blank.status).toBe(400);
    expect(await blank.json()).toMatchObject({ code: 'NAME_REQUIRED' });
    const long = await signUp('a'.repeat(101));
    expect(await long.json()).toMatchObject({ code: 'NAME_TOO_LONG' });
  });

  test('a signed-in person cannot blank their name either', async () => {
    const { cookie } = await api.signUp();
    const response = await api.send('POST', '/api/auth/update-user', {
      cookie,
      body: { name: '  ' },
      headers: origin,
    });
    expect(response.status).toBe(400);
  });
});
