// Follows the events of one run over SSE. A dropped connection, a sleeping laptop or a lost
// network is picked up again from the last event seen.
import type { StoredRunEvent } from '@datapilot/contracts';
import { ApiError } from '@/lib/api';
import type { Place } from './api';

export type FollowOptions = {
  onEvent: (event: StoredRunEvent) => void;
  /** False while the connection is being made again. */
  onConnection: (connected: boolean) => void;
  signal: AbortSignal;
  /** The server pings every 5 seconds: a longer silence means the connection is dead. */
  silenceMs?: number;
  retryMs?: number;
};

const ENDINGS = new Set(['run.completed', 'run.failed', 'run.cancelled']);

/** Resolves when the run has ended or `signal` aborts. Rejects when access is refused. */
export async function followEvents(
  place: Place,
  runId: string,
  { onEvent, onConnection, signal, silenceMs = 15_000, retryMs = 500 }: FollowOptions,
): Promise<void> {
  const url = `${window.location.origin}/api/organizations/${place.organizationId}/workspaces/${place.workspaceId}/runs/${runId}/events`;
  let after = 0;
  let failures = 0;
  /** Drops the current connection, or ends the current pause. */
  let wake = () => {};
  const reconnect = () => wake();
  const offline = () => {
    onConnection(false);
    wake();
  };
  const visible = () => {
    if (document.visibilityState === 'visible') wake();
  };
  window.addEventListener('online', reconnect);
  window.addEventListener('offline', offline);
  document.addEventListener('visibilitychange', visible);
  signal.addEventListener('abort', reconnect);

  try {
    while (!signal.aborted) {
      const connection = new AbortController();
      wake = () => connection.abort();
      let silence: ReturnType<typeof setTimeout> | undefined;
      const heard = () => {
        clearTimeout(silence);
        silence = setTimeout(() => connection.abort(), silenceMs);
      };
      try {
        heard();
        const response = await fetch(url, {
          headers: {
            accept: 'text/event-stream',
            ...(after ? { 'last-event-id': String(after) } : {}),
          },
          signal: connection.signal,
        });
        if ([401, 403, 404].includes(response.status)) {
          throw new ApiError(response.status, response.status === 403 ? 'FORBIDDEN' : 'NOT_FOUND');
        }
        if (!response.ok || !response.body) throw new ApiError(response.status, 'generic');
        onConnection(true);
        failures = 0;
        const reader = response.body.getReader();
        // A response made by hand, as in a test, does not end with the signal.
        connection.signal.addEventListener('abort', () => void reader.cancel().catch(() => {}));
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done || connection.signal.aborted) break;
          heard();
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            const data = frame.split('\n').find((line) => line.startsWith('data: '));
            if (!data) continue;
            const stored = JSON.parse(data.slice(6)) as StoredRunEvent;
            if (stored.seq <= after) continue;
            after = stored.seq;
            onEvent(stored);
            if (ENDINGS.has(stored.event.type)) return;
          }
        }
      } catch (error) {
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) throw error;
      } finally {
        clearTimeout(silence);
        connection.abort();
      }
      if (signal.aborted) return;
      onConnection(false);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.min(retryMs * 2 ** failures++, 5000));
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  } finally {
    window.removeEventListener('online', reconnect);
    window.removeEventListener('offline', offline);
    document.removeEventListener('visibilitychange', visible);
    signal.removeEventListener('abort', reconnect);
  }
}
