// Shared by the API tests: a whole API over a test database, and signed-in users.
import { createLogger, DEFAULT_DATA_LIMITS, type Logger, type SyncQueue } from '@datapilot/core';
import { type TestDatabase, unique } from '@datapilot/db/testing';
import { createApi } from '../src/app.ts';
import { createAuth } from '../src/auth/index.ts';

export const APP_URL = 'http://app.test';

export function testApi(
  database: TestDatabase,
  options: { logger?: Logger; syncQueue?: SyncQueue } = {},
) {
  const auth = createAuth({
    db: database.db,
    secret: 'a-secret-that-is-only-for-tests-0123456789',
    appUrl: APP_URL,
  });
  const app = createApi({
    logger: options.logger ?? createLogger({ write: () => {} }),
    checkDatabase: database.ping,
    checkRedis: async () => {},
    db: database.db,
    auth,
    appUrl: APP_URL,
    data: {
      db: database.db,
      keyring: { currentId: '1', keys: new Map([['1', Buffer.alloc(32, 7)]]) },
      // The test database servers are on this machine.
      network: async () => ({ allow: ['127.0.0.1/32'] }),
      limits: DEFAULT_DATA_LIMITS,
    },
    syncQueue: options.syncQueue ?? { enqueue: async () => {} },
  });

  const send = (
    method: string,
    path: string,
    options: { cookie?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) =>
    app.handle(
      new Request(`${APP_URL}${path}`, {
        method,
        headers: {
          ...(options.cookie ? { cookie: options.cookie } : {}),
          ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...options.headers,
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      }),
    );

  /** A new account and its session cookie. Calls the library directly, past the rate limit. */
  async function signUp() {
    const email = `${unique('person')}@test.local`;
    const { headers, response } = await auth.api.signUpEmail({
      body: { email, password: 'correct-horse-battery', name: 'Person' },
      returnHeaders: true,
    });
    const cookie = headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    return { userId: response.user.id, email, cookie };
  }

  return { app, send, signUp };
}
