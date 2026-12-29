import { Redis } from 'ioredis';
import type { Logger } from '../logger.ts';

/**
 * Tells listeners that a run has new events. It only wakes them: the events are read from the
 * database, so a lost announcement delays them and loses nothing.
 */
export type Announcer = {
  publish: (runId: string) => Promise<void>;
  /** Resolves once listening, or shortly after when Redis cannot be reached. */
  subscribe: (runId: string, wake: () => void) => Promise<() => void>;
  close: () => void;
};

/** How long a subscription may take before the caller goes on by polling alone. */
const SUBSCRIBE_WAIT_MS = 500;

export function createRedisAnnouncer(
  url: string,
  options: { prefix?: string; logger?: Logger } = {},
): Announcer {
  const { prefix = 'datapilot', logger } = options;
  const channel = (runId: string) => `${prefix}:run:${runId}`;
  const listeners = new Map<string, Set<() => void>>();

  // A publish while disconnected fails at once instead of waiting.
  const publisher = new Redis(url, { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
  const subscriber = new Redis(url, { maxRetriesPerRequest: null });
  for (const client of [publisher, subscriber]) {
    client.on('error', (error) => logger?.warn('run announcement connection error', { error }));
  }
  subscriber.on('message', (name: string) => {
    for (const wake of listeners.get(name) ?? []) wake();
  });

  return {
    async publish(runId) {
      await publisher.publish(channel(runId), '1').catch(() => {});
    },
    async subscribe(runId, wake) {
      const name = channel(runId);
      const set = listeners.get(name) ?? new Set();
      listeners.set(name, set.add(wake));
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        subscriber.subscribe(name).catch(() => {}),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, SUBSCRIBE_WAIT_MS);
        }),
      ]);
      clearTimeout(timer);
      return () => {
        set.delete(wake);
        if (set.size > 0 || listeners.get(name) !== set) return;
        listeners.delete(name);
        subscriber.unsubscribe(name).catch(() => {});
      };
    },
    close() {
      publisher.disconnect();
      subscriber.disconnect();
    },
  };
}
