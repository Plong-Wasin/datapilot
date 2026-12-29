// Factories live here. Each ticket that adds a table adds its factory beside this one.
import { randomUUID } from 'node:crypto';
import type { Database } from '../client.ts';
import { user } from '../schema/auth.ts';
import { conversations } from '../schema/conversations.ts';
import { dataSources } from '../schema/data-sources.ts';
import { modelChoices, providerConnections } from '../schema/models.ts';
import { agentRuns } from '../schema/runs.ts';
import {
  organizationMembers,
  organizations,
  workspaceMembers,
  workspaces,
} from '../schema/tenancy.ts';

/** A value no other test, file or run produces: use it for names, emails and Redis prefixes. */
export const unique = (label: string) => `${label}-${randomUUID().slice(0, 8)}`;

type Db = Database['db'];

function one<T>(rows: T[]): T {
  const [row] = rows;
  if (!row) throw new Error('factory inserted nothing');
  return row;
}

export async function createUser(db: Db, values: Partial<typeof user.$inferInsert> = {}) {
  const name = unique('user');
  return one(
    await db
      .insert(user)
      .values({ id: randomUUID(), name, email: `${name}@test.local`, ...values })
      .returning(),
  );
}

export async function createOrganization(db: Db) {
  return one(
    await db
      .insert(organizations)
      .values({ name: unique('organization') })
      .returning(),
  );
}

export async function createMember(
  db: Db,
  organizationId: string,
  role: (typeof organizationMembers.$inferInsert)['role'] = 'member',
) {
  const { id: userId } = await createUser(db);
  return one(
    await db.insert(organizationMembers).values({ organizationId, userId, role }).returning(),
  );
}

export async function createWorkspace(db: Db, organizationId: string) {
  return one(
    await db
      .insert(workspaces)
      .values({ organizationId, name: unique('workspace') })
      .returning(),
  );
}

export async function createWorkspaceMember(db: Db, values: typeof workspaceMembers.$inferInsert) {
  return one(await db.insert(workspaceMembers).values(values).returning());
}

export async function createDataSource(
  db: Db,
  values: Pick<typeof dataSources.$inferInsert, 'organizationId' | 'workspaceId'> &
    Partial<typeof dataSources.$inferInsert>,
) {
  return one(
    await db
      .insert(dataSources)
      .values({
        name: unique('source'),
        type: 'postgresql',
        host: 'db.invalid',
        port: 5432,
        database: 'shop',
        user: 'reader',
        passwordCiphertext: '',
        tls: 'off',
        modelSharing: 'schema_only',
        ...values,
      })
      .returning(),
  );
}

export async function createProviderConnection(
  db: Db,
  values: Pick<typeof providerConnections.$inferInsert, 'organizationId'> &
    Partial<typeof providerConnections.$inferInsert>,
) {
  return one(
    await db
      .insert(providerConnections)
      .values({ name: unique('connection'), provider: 'anthropic', ...values })
      .returning(),
  );
}

export async function createModelChoice(db: Db, values: typeof modelChoices.$inferInsert) {
  return one(await db.insert(modelChoices).values(values).returning());
}

export async function createConversation(
  db: Db,
  values: Pick<
    typeof conversations.$inferInsert,
    'organizationId' | 'workspaceId' | 'authorUserId'
  > &
    Partial<typeof conversations.$inferInsert>,
) {
  return one(
    await db
      .insert(conversations)
      .values({ title: unique('conversation'), ...values })
      .returning(),
  );
}

export async function createAgentRun(
  db: Db,
  conversation: typeof conversations.$inferSelect,
  values: Partial<typeof agentRuns.$inferInsert> = {},
) {
  const { id: conversationId, organizationId, workspaceId, authorUserId } = conversation;
  return one(
    await db
      .insert(agentRuns)
      .values({
        conversationId,
        organizationId,
        workspaceId,
        authorUserId,
        question: unique('question'),
        ...values,
      })
      .returning(),
  );
}
