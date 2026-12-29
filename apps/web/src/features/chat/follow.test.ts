import '../../test/dom';
import { afterEach, expect, test } from 'bun:test';
import type { RunEvent } from '@datapilot/contracts';
import { followEvents } from './follow';

const place = { organizationId: 'o', workspaceId: 'w' };
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const frame = (seq: number, event: RunEvent) =>
  `id: ${seq}\ndata: ${JSON.stringify({ seq, attempt: 1, event })}\n\n`;
const started: RunEvent = { type: 'attempt.started' };
const completed: RunEvent = { type: 'run.completed' };

/** One connection for each script entry. `open` keeps it open and silent after its frames. */
function serve(script: { frames?: string[]; open?: boolean; status?: number }[]) {
  const asked: (string | null)[] = [];
  globalThis.fetch = (async (_: string, init: RequestInit) => {
    asked.push(new Headers(init.headers).get('last-event-id'));
    const next = script[asked.length - 1] ?? { frames: [] };
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const text of next.frames ?? []) controller.enqueue(new TextEncoder().encode(text));
        if (!next.open) controller.close();
      },
    });
    return new Response(body, { status: next.status ?? 200 });
  }) as typeof fetch;
  return asked;
}

function follow(more: { silenceMs?: number } = {}) {
  const seen: number[] = [];
  const connection: boolean[] = [];
  const stop = new AbortController();
  const done = followEvents(place, 'r', {
    onEvent: (stored) => seen.push(stored.seq),
    onConnection: (connected) => connection.push(connected),
    signal: stop.signal,
    retryMs: 5,
    ...more,
  });
  return { seen, connection, stop, done };
}

test('a dropped stream is taken up after the last event seen, without repeats', async () => {
  const asked = serve([
    { frames: [frame(1, started)] },
    { frames: [frame(1, started), frame(2, completed)] },
  ]);
  const run = follow();
  await run.done;
  expect(asked).toEqual([null, '1']);
  expect(run.seen).toEqual([1, 2]);
  expect(run.connection).toEqual([true, false, true]);
});

test('a silent stream, as after sleep, is given up and opened again', async () => {
  const asked = serve([
    { frames: [frame(1, started)], open: true },
    { frames: [frame(2, completed)] },
  ]);
  const run = follow({ silenceMs: 30 });
  await run.done;
  expect(asked).toEqual([null, '1']);
  expect(run.seen).toEqual([1, 2]);
});

test('a lost network is said at once, and the return of it reconnects at once', async () => {
  const asked = serve([
    { frames: [frame(1, started)], open: true },
    { frames: [frame(2, completed)] },
  ]);
  const run = follow();
  await Bun.sleep(10);
  window.dispatchEvent(new Event('offline'));
  expect(run.connection.at(-1)).toBe(false);
  window.dispatchEvent(new Event('online'));
  await run.done;
  expect(asked).toEqual([null, '1']);
});

test('refused access stops the follower', async () => {
  const asked = serve([{ status: 403 }]);
  await expect(follow().done).rejects.toMatchObject({ status: 403 });
  expect(asked).toHaveLength(1);
});

test('aborting ends the follower', async () => {
  serve([{ open: true }]);
  const run = follow();
  await Bun.sleep(10);
  run.stop.abort();
  await run.done;
});
