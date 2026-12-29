// The real API over a test database, reached through `fetch` the way the browser reaches it.
import './dom';
import { createApi } from '@datapilot/api';
import { createLogger, type ModelDeps } from '@datapilot/core';
import { createTestDatabase, unique } from '@datapilot/db/testing';
import { createAuth } from '../../../api/src/auth/index.ts';
import { type DataOptions, dataDeps } from './data-deps';
import { APP_ORIGIN } from './dom';

export const PASSWORD = 'correct-horse-battery';

export async function startApi(options: DataOptions & { platform?: ModelDeps['platform'] } = {}) {
  const database = await createTestDatabase();
  const auth = createAuth({
    db: database.db,
    secret: 'a-secret-that-is-only-for-tests-0123456789',
    appUrl: APP_ORIGIN,
  });
  const data = dataDeps(database, options);
  const { keyring, network } = data.data;
  const app = createApi({
    logger: createLogger({ write: () => {} }),
    checkDatabase: database.ping,
    checkRedis: async () => {},
    ...data,
    models: { db: database.db, keyring, network, platform: options.platform ?? {} },
    db: database.db,
    auth,
    appUrl: APP_ORIGIN,
  });

  let cookie = '';
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (cookie) request.headers.set('cookie', cookie);
    // A browser names the page's origin on every write.
    request.headers.set('origin', APP_ORIGIN);
    const response = await app.handle(request);
    for (const value of response.headers.getSetCookie()) {
      const pair = value.split(';')[0] ?? '';
      cookie = pair.endsWith('=') ? '' : pair;
    }
    return response;
  }) as typeof fetch;

  /** A new account, past the rate limit, signed in as the current browser. */
  async function signIn(name = 'Person') {
    const email = `${unique('person')}@test.local`;
    const { headers, response } = await auth.api.signUpEmail({
      body: { email, password: PASSWORD, name },
      returnHeaders: true,
    });
    const own = headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    cookie = own;
    return { userId: response.user.id, email, name, cookie: own };
  }

  return {
    database,
    signIn,
    /** Switches the browser to another account's session, or to nobody. */
    as: (account: { cookie: string } | null) => {
      cookie = account?.cookie ?? '';
    },
    async stop() {
      globalThis.fetch = realFetch;
      await database.drop();
    },
  };
}
