// Shared by the data source, schema sync and query execution tests: a workspace with an admin and
// an analyst, and data sources that point to a throwaway customer database on the test server.
import type { ConnectorSettings } from '@datapilot/connectors';
import { createPostgresFixture } from '@datapilot/connectors/testing/postgres';
import type { DataSourceInput } from '@datapilot/contracts';
import {
  createMember,
  createOrganization,
  createTestDatabase,
  createWorkspace,
  createWorkspaceMember,
  unique,
} from '@datapilot/db/testing';
import { loadActor } from '../access/load.ts';
import { requestSync, runSync } from '../schema-sync/index.ts';
import {
  createDataSource,
  type DataDeps,
  DEFAULT_DATA_LIMITS,
  type Limits,
  setAllowedTables,
} from './index.ts';

export async function createWorld() {
  const database = await createTestDatabase();
  const customer = await createPostgresFixture();
  const keyring = { currentId: '1', keys: new Map([['1', Buffer.alloc(32, 1)]]) };

  const deps = (limits: Partial<Limits> = {}, more: Partial<DataDeps> = {}): DataDeps => ({
    db: database.db,
    keyring,
    network: async () => ({ allow: ['127.0.0.1/32'] }),
    limits: { ...DEFAULT_DATA_LIMITS, ...limits },
    ...more,
  });

  async function tenant() {
    const organization = await createOrganization(database.db);
    const workspace = await createWorkspace(database.db, organization.id);
    const person = async (role: 'admin' | 'analyst' | 'viewer') => {
      const member = await createMember(database.db, organization.id);
      await createWorkspaceMember(database.db, {
        organizationId: organization.id,
        workspaceId: workspace.id,
        memberId: member.id,
        role,
      });
      return loadActor(database.db, member.userId, organization.id);
    };
    return {
      organization,
      workspaceId: workspace.id,
      admin: await person('admin'),
      analyst: await person('analyst'),
      person,
    };
  }

  const input = (
    settings: ConnectorSettings,
    more: Partial<DataSourceInput> = {},
  ): DataSourceInput => ({
    name: unique('source'),
    type: 'postgresql',
    host: settings.host,
    port: settings.port,
    database: settings.database,
    user: settings.user,
    password: settings.password,
    tls: 'off',
    modelSharing: 'schema_only',
    ...more,
  });

  /** Runs a requested sync as the worker would. */
  async function sync(of: DataDeps, at: Awaited<ReturnType<typeof tenant>>, sourceId: string) {
    let id = '';
    const queue = {
      enqueue: async (syncId: string) => {
        id = syncId;
      },
    };
    await requestSync(of, queue, at.admin, at.workspaceId, sourceId);
    return runSync(of, id, { lastAttempt: true });
  }

  /** A synced data source with these tables of `shop` allowed. */
  async function source(
    of: DataDeps,
    at: Awaited<ReturnType<typeof tenant>>,
    allowed: string[] = ['customers', 'orders'],
    settings?: ConnectorSettings,
  ) {
    const created = await createDataSource(
      of,
      at.admin,
      at.workspaceId,
      input(settings ?? (await customer.reader())),
    );
    await sync(of, at, created.id);
    await setAllowedTables(
      of.db,
      at.admin,
      at.workspaceId,
      created.id,
      allowed.map((name) => ({ schema: 'shop', name })),
    );
    return created;
  }

  return {
    database,
    customer,
    deps,
    tenant,
    input,
    sync,
    source,
    async drop() {
      await customer.drop();
      await database.drop();
    },
  };
}
