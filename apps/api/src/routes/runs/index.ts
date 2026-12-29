import type { StoredRunEvent } from '@datapilot/contracts';
import { type Announcer, cancelRun, followRun, getRun, listRunQueries } from '@datapilot/core';
import { Elysia } from 'elysia';
import { type IdentityDeps, session } from '../../auth/plugin.ts';

export type RunRouteDeps = IdentityDeps & { announcer: Announcer; pollMs?: number };

/** Longest silence on a stream; the server and proxies close idle connections. */
const PING_MS = 5000;

const frame = ({ seq, attempt, event }: StoredRunEvent) =>
  `id: ${seq}\ndata: ${JSON.stringify({ seq, attempt, event })}\n\n`;

function eventStream(events: AsyncGenerator<StoredRunEvent | null>, stop: AbortController) {
  const encoder = new TextEncoder();
  let sent = Date.now();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      // Sends the headers at once.
      controller.enqueue(encoder.encode(': open\n\n'));
    },
    async pull(controller) {
      while (true) {
        // A failure, such as access removed, ends the stream; the next request says why.
        const { done, value } = await events.next().catch(() => ({ done: true, value: null }));
        if (stop.signal.aborted) return;
        if (done) return controller.close();
        if (!value && Date.now() - sent < PING_MS) continue;
        sent = Date.now();
        return controller.enqueue(encoder.encode(value ? frame(value) : ': ping\n\n'));
      }
    },
    async cancel() {
      stop.abort();
      // Ends a generator parked at a `yield`, which the signal alone would leave listening.
      await events.return(undefined).catch(() => {});
    },
  });
  return new Response(body, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      // Keeps a proxy from holding events back.
      'x-accel-buffering': 'no',
    },
  });
}

export function runRoutes(deps: RunRouteDeps) {
  const { db } = deps;
  return new Elysia({ prefix: '/api/organizations/:organizationId/workspaces/:workspaceId/runs' })
    .use(session(deps))
    .get('/:runId', async ({ actorFor, params }) =>
      getRun(db, await actorFor(params.organizationId), params.workspaceId, params.runId),
    )
    .get('/:runId/queries', async ({ actorFor, params }) =>
      listRunQueries(db, await actorFor(params.organizationId), params.workspaceId, params.runId),
    )
    .post('/:runId/cancel', async ({ actorFor, params }) =>
      cancelRun(deps, await actorFor(params.organizationId), params.workspaceId, params.runId),
    )
    .get('/:runId/events', async ({ actorFor, params, request }) => {
      const last = Number(request.headers.get('last-event-id'));
      const stop = new AbortController();
      request.signal.addEventListener('abort', () => stop.abort(), { once: true });
      const events = await followRun(
        deps,
        await actorFor(params.organizationId),
        params.workspaceId,
        params.runId,
        { after: Number.isSafeInteger(last) && last > 0 ? last : 0, signal: stop.signal },
      );
      return eventStream(events, stop);
    });
}
