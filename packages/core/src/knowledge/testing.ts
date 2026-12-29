// Shared by the knowledge tests: an organization with a workspace, a person for each role, and
// data sources whose schema snapshot and allowed tables are written directly: no customer database.
import type { SchemaObject } from '@datapilot/connectors';
import type { KnowledgeItemInput } from '@datapilot/contracts';
import { allowedTables, knowledgeItems, knowledgeVersions, schemaSnapshots } from '@datapilot/db';
import {
  createDataSource,
  createMember,
  createOrganization,
  createWorkspace,
  createWorkspaceMember,
  type TestDatabase,
} from '@datapilot/db/testing';
import { eq } from 'drizzle-orm';
import { loadActor } from '../access/load.ts';
import { DEFAULT_DATA_LIMITS, ownerColumns } from '../data-sources/index.ts';
import { createKnowledge } from './index.ts';

const object = (name: string, columns: string[]): SchemaObject => ({
  schema: 'shop',
  name,
  kind: 'table',
  comment: null,
  rowEstimate: null,
  columns: columns.map((column) => ({
    name: column,
    dataType: 'text',
    nullable: true,
    comment: null,
  })),
  primaryKey: [columns[0] as string],
  foreignKeys: [],
});

export const SHOP = [
  object('orders', ['id', 'customer_id', 'total']),
  object('customers', ['id', 'name']),
  object('secrets', ['id', 'token']),
];

export async function createKnowledgeWorld(database: TestDatabase) {
  const { db } = database;
  const deps = {
    db,
    keyring: { currentId: '1', keys: new Map([['1', Buffer.alloc(32, 1)]]) },
    network: async () => ({ allow: [] }),
    limits: DEFAULT_DATA_LIMITS,
  };
  const organization = await createOrganization(db);
  const workspace = await createWorkspace(db, organization.id);

  const member = async (
    organizationRole: 'owner' | 'admin' | 'member',
    workspaceRole?: 'admin' | 'analyst' | 'viewer',
    workspaceId: string = workspace.id,
  ) => {
    const found = await createMember(db, organization.id, organizationRole);
    if (workspaceRole) {
      await createWorkspaceMember(db, {
        organizationId: organization.id,
        workspaceId,
        memberId: found.id,
        role: workspaceRole,
      });
    }
    return loadActor(db, found.userId, organization.id);
  };

  /** A synced data source of the workspace, with `orders` and `customers` allowed. */
  async function source(workspaceId: string = workspace.id) {
    const created = await createDataSource(db, { organizationId: organization.id, workspaceId });
    const columns = ownerColumns(created);
    const snapshot = (objects: SchemaObject[], at = new Date()) =>
      db.insert(schemaSnapshots).values({ ...columns, objects, difference: {}, createdAt: at });
    const allow = async (...names: string[]) => {
      await db.delete(allowedTables).where(eq(allowedTables.dataSourceId, created.id));
      if (names.length === 0) return;
      await db
        .insert(allowedTables)
        .values(
          names.map((name) => ({ ...columns, schema: 'shop', name, kind: 'table' as const })),
        );
    };
    await snapshot(SHOP);
    await allow('orders', 'customers');
    return { id: created.id, allow, snapshot };
  }

  return {
    db,
    deps,
    organization,
    workspaceId: workspace.id,
    member,
    source,
    people: {
      owner: await member('owner'),
      orgAdmin: await member('admin'),
      admin: await member('member', 'admin'),
      analyst: await member('member', 'analyst'),
      viewer: await member('member', 'viewer'),
    },
  };
}

export type KnowledgeWorld = Awaited<ReturnType<typeof createKnowledgeWorld>>;

export const term = (
  title: string,
  more: Partial<KnowledgeItemInput> = {},
): KnowledgeItemInput => ({
  type: 'term',
  title,
  body: 'What it means.',
  save: 'approve',
  ...more,
});

/** Writes an item in the workspace, or in the organization. */
export const write = (
  world: KnowledgeWorld,
  input: KnowledgeItemInput,
  actor = world.people.admin,
  scope: 'workspace' | 'organization' = 'workspace',
) =>
  createKnowledge(world.deps, actor, scope === 'workspace' ? world.workspaceId : undefined, input);

/** The code and status a refused call answered with. */
export const refused = (call: Promise<unknown>) =>
  call.then(
    () => 'accepted',
    (error: { status?: number; code?: string }) => `${error.status} ${error.code}`,
  );

/** What a person had read of an item: a save or a restore names it, and is refused if it moved. */
export async function readOf(db: TestDatabase['db'], itemId: string) {
  const [item] = await db.select().from(knowledgeItems).where(eq(knowledgeItems.id, itemId));
  const versions = await db
    .select()
    .from(knowledgeVersions)
    .where(eq(knowledgeVersions.itemId, itemId));
  const open = versions.find(
    (each) => each.origin === 'person' && ['draft', 'pending'].includes(each.status),
  );
  return {
    approvedVersionId: item?.approvedVersionId ?? null,
    openVersion: open ? { id: open.id, updatedAt: open.updatedAt.toISOString() } : null,
  };
}
