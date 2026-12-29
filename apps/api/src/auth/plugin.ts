import { type Actor, AppError, type Db, loadActor } from '@datapilot/core';
import { Elysia } from 'elysia';
import type { Auth } from './index.ts';

export type IdentityDeps = { db: Db; auth: Auth; appUrl: string };

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Gives a route the signed-in user, and the actor for an organization id. */
export function session({ db, auth, appUrl }: IdentityDeps) {
  const origin = new URL(appUrl).origin;
  return new Elysia({ name: 'session', seed: auth }).derive(
    { as: 'scoped' },
    async ({ request }) => {
      // Browsers send `Origin` on every cross-origin write; the session cookie alone is not enough.
      const from = request.headers.get('origin');
      if (from !== null && from !== origin && !SAFE_METHODS.has(request.method)) {
        throw new AppError(403, 'FORBIDDEN_ORIGIN', 'This request came from another site');
      }
      const found = await auth.api.getSession({ headers: request.headers });
      if (!found) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in first');
      const userId = found.user.id;
      return {
        userId,
        actorFor: (organizationId: string): Promise<Actor> => loadActor(db, userId, organizationId),
      };
    },
  );
}

/** Mounts sign-up, sign-in and session endpoints under `/api/auth`. */
export function authRoutes({ auth }: IdentityDeps, trustedProxies: boolean) {
  return new Elysia().all(
    '/api/auth/*',
    ({ request, server }) => {
      // The rate limit keys on this header, so what the client sent is replaced by the address it
      // connected from. A forwarded chain is kept only when proxies are declared.
      const headers = new Headers(request.headers);
      const peer = server?.requestIP(request)?.address;
      const forwarded = trustedProxies ? headers.get('x-forwarded-for') : null;
      headers.delete('x-forwarded-for');
      if (peer) headers.set('x-forwarded-for', forwarded ? `${forwarded}, ${peer}` : peer);
      return auth.handler(new Request(request, { headers }));
    },
    { parse: 'none' },
  );
}
