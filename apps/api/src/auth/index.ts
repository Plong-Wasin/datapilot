import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import type { Logger } from '@datapilot/core';
import { account, type Database, rateLimit, session, user, verification } from '@datapilot/db';
import { betterAuth } from 'better-auth';

export type AuthConfig = {
  db: Database['db'];
  secret: string;
  /** The one origin the browser uses. */
  appUrl: string;
  production?: boolean;
  /** Addresses or CIDR ranges of proxies whose `x-forwarded-for` entries are believed. */
  trustedProxies?: string[];
  logger?: Logger;
};

/** Identity and sessions only. Organizations and roles are ours (ADR 0003). */
export function createAuth(config: AuthConfig) {
  return betterAuth({
    secret: config.secret,
    baseURL: config.appUrl,
    basePath: '/api/auth',
    trustedOrigins: [new URL(config.appUrl).origin],
    database: drizzleAdapter(config.db, {
      provider: 'pg',
      schema: { user, session, account, verification, rateLimit },
    }),
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    // In the database, so several API processes count the same attempts.
    rateLimit: {
      enabled: true,
      storage: 'database',
      customRules: { '/sign-in/email': { window: 60, max: 5 } },
    },
    advanced: {
      useSecureCookies: config.production || config.appUrl.startsWith('https://'),
      // Stated because the library turns this check off under test.
      disableOriginCheck: false,
      ipAddress: { trustedProxies: config.trustedProxies },
    },
    // Messages only: the arguments can hold a failed query with its parameters.
    logger: {
      disabled: !config.logger,
      level: 'warn',
      log: (level, message) => config.logger?.[level](message),
    },
    telemetry: { enabled: false },
  });
}

export type Auth = ReturnType<typeof createAuth>;
