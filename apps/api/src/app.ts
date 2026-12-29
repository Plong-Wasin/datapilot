import {
  type Announcer,
  AppError,
  type DiscoveryQueue,
  type Enqueue,
  type Logger,
  type ModelDeps,
} from '@datapilot/core';
import { Elysia } from 'elysia';
import { authRoutes } from './auth/plugin.ts';
import { answerFeedbackRoutes } from './routes/answer-feedback/index.ts';
import { auditRoutes } from './routes/audit/index.ts';
import { conversationRoutes } from './routes/conversations/index.ts';
import { type DataRouteDeps, dataSourceRoutes } from './routes/data-sources/index.ts';
import { exampleQuestionRoutes } from './routes/example-questions/index.ts';
import { exportRoutes } from './routes/exports/index.ts';
import { invitationRoutes } from './routes/invitations/index.ts';
import { knowledgeRoutes } from './routes/knowledge/index.ts';
import { knowledgeDiscoveryRoutes } from './routes/knowledge-discovery/index.ts';
import { modelRoutes } from './routes/models/index.ts';
import { organizationRoutes } from './routes/organizations/index.ts';
import { queryRoutes } from './routes/queries/index.ts';
import { reportRoutes } from './routes/reports/index.ts';
import { runRoutes } from './routes/runs/index.ts';
import { usageRoutes } from './routes/usage/index.ts';
import { workspaceRoutes } from './routes/workspaces/index.ts';

export type AppDeps = {
  logger: Logger;
  /** Each rejects when its service cannot be reached. */
  checkDatabase: () => Promise<void>;
  checkRedis: () => Promise<void>;
  healthTimeoutMs?: number;
};

type ErrorBody = {
  error: { code: string; message: string; details?: Record<string, string> };
};

const errorBody = (code: string, message: string, details?: Record<string, string>): ErrorBody => ({
  error: { code, message, ...(details && { details }) },
});

// A caller's id is kept only when it is safe to write into a header and a log line.
const REQUEST_ID = /^[A-Za-z0-9._-]{1,128}$/;

async function state(check: () => Promise<void>, timeoutMs: number): Promise<'up' | 'down'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
  });
  try {
    await Promise.race([check(), timeout]);
    return 'up';
  } catch {
    return 'down';
  } finally {
    clearTimeout(timer);
  }
}

export function createApp(deps: AppDeps) {
  const { logger, healthTimeoutMs = 2_000 } = deps;

  return new Elysia()
    .derive({ as: 'global' }, ({ request, set }) => {
      const given = request.headers.get('x-request-id');
      const requestId = given && REQUEST_ID.test(given) ? given : crypto.randomUUID();
      set.headers['x-request-id'] = requestId;
      return { requestId };
    })
    .onError({ as: 'global' }, ({ code, error, set, request }) => {
      // Errors raised before `derive` ran, such as an unknown route, still get an id.
      set.headers['x-request-id'] ??= crypto.randomUUID();
      const answer = (
        status: number,
        errorCode: string,
        message: string,
        details?: Record<string, string>,
      ) => {
        set.status = status;
        return errorBody(errorCode, message, details);
      };
      if (error instanceof AppError) {
        return answer(error.status, error.code, error.message, error.details);
      }
      if (code === 'NOT_FOUND') return answer(404, 'NOT_FOUND', 'Not found');
      if (code === 'VALIDATION') return answer(422, 'VALIDATION', 'The request is not valid');
      if (code === 'PARSE') return answer(400, 'BAD_REQUEST', 'The request body cannot be read');
      logger.error('request failed', {
        requestId: set.headers['x-request-id'],
        method: request.method,
        path: new URL(request.url).pathname,
        error,
      });
      return answer(500, 'INTERNAL', 'Something went wrong');
    })
    .get('/health', async ({ set }) => {
      const [database, redis] = await Promise.all([
        state(deps.checkDatabase, healthTimeoutMs),
        state(deps.checkRedis, healthTimeoutMs),
      ]);
      const healthy = database === 'up' && redis === 'up';
      if (!healthy) set.status = 503;
      return { status: healthy ? 'ok' : 'degraded', database, redis } as const;
    });
}

export type ApiDeps = AppDeps &
  DataRouteDeps & {
    behindProxy?: boolean;
    /** Without it there is no platform access, and addresses follow the data sources' policy. */
    models?: ModelDeps;
    /** Without it a discovery stays queued until it is closed as abandoned. */
    discoveryQueue?: DiscoveryQueue;
    /** Without it runs stay queued until a worker finds them, and streams poll. */
    runs?: { enqueue: Enqueue; announcer: Announcer; pollMs?: number };
  };

const NO_RUN_SERVICES: NonNullable<ApiDeps['runs']> = {
  enqueue: async () => {},
  announcer: { publish: async () => {}, subscribe: async () => () => {}, close: () => {} },
};

/** The whole API: `createApp` plus everything under `/api`. */
export function createApi(deps: ApiDeps) {
  const { db, keyring, network } = deps.data;
  const models = deps.models ?? { db, keyring, network, platform: {} };
  const runs = deps.runs ?? NO_RUN_SERVICES;
  return createApp(deps)
    .use(authRoutes(deps, deps.behindProxy ?? false))
    .use(organizationRoutes(deps))
    .use(workspaceRoutes(deps))
    .use(invitationRoutes(deps))
    .use(auditRoutes(deps))
    .use(usageRoutes(deps))
    .use(dataSourceRoutes(deps))
    .use(queryRoutes(deps))
    .use(answerFeedbackRoutes(deps))
    .use(knowledgeRoutes(deps))
    .use(
      knowledgeDiscoveryRoutes({
        ...deps,
        models,
        discoveryQueue: deps.discoveryQueue ?? { enqueue: async () => {} },
      }),
    )
    .use(reportRoutes(deps))
    .use(exportRoutes(deps))
    .use(modelRoutes({ ...deps, models }))
    .use(conversationRoutes({ ...deps, enqueue: runs.enqueue, announcer: runs.announcer }))
    .use(exampleQuestionRoutes({ ...deps, models }))
    .use(runRoutes({ ...deps, ...runs }));
}

export type App = ReturnType<typeof createApi>;
