// The data source half of the API, which these screens never reach.
import { DEFAULT_DATA_LIMITS } from '@datapilot/core';
import type { TestDatabase } from '@datapilot/db/testing';

export const dataDeps = (database: TestDatabase) => ({
  data: {
    db: database.db,
    keyring: { currentId: '1', keys: new Map([['1', Buffer.alloc(32, 7)]]) },
    network: async () => ({ allow: [] }),
    limits: DEFAULT_DATA_LIMITS,
  },
  syncQueue: { enqueue: async () => {} },
});
