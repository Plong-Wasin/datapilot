// The data source half of the API. Screens that never reach it take the defaults.
import { type DataDeps, DEFAULT_DATA_LIMITS, type SyncQueue } from '@datapilot/core';
import type { TestDatabase } from '@datapilot/db/testing';

export type DataOptions = {
  /** Private addresses a data source may be on. */
  allow?: string[];
  limits?: Partial<DataDeps['limits']>;
  /** The sample database URL, read at each use so that a test can set it. */
  sample?: () => string | undefined;
  /** Stands in for the worker. */
  enqueue?: (syncId: string, data: DataDeps) => Promise<void>;
};

export function dataDeps(database: TestDatabase, options: DataOptions = {}) {
  const data: DataDeps = {
    db: database.db,
    keyring: { currentId: '1', keys: new Map([['1', Buffer.alloc(32, 7)]]) },
    network: async () => ({ allow: options.allow ?? [] }),
    limits: { ...DEFAULT_DATA_LIMITS, ...options.limits },
    get sample() {
      return options.sample?.();
    },
  };
  const syncQueue: SyncQueue = {
    enqueue: async (syncId) => options.enqueue?.(syncId, data),
  };
  return { data, syncQueue };
}
