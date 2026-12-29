import { randomUUID } from 'node:crypto';
import {
  type Candidate,
  createModelAdapter,
  createRoutedAdapter,
  ModelError,
  type ModelErrorCode,
  type RoutingOptions,
} from '@datapilot/ai';
import { ConnectorError, resolveAddress } from '@datapilot/connectors';
import {
  type ConnectionRef,
  MODEL_PROVIDERS,
  MODEL_TASKS,
  type ModelChoiceEntry,
  type ModelProvider,
  type ModelTask,
  type ProviderConnectionInput,
  type ProviderConnectionUpdateInput,
  SUGGESTED_MODELS,
} from '@datapilot/contracts';
import { auditEntries, modelChoices, providerConnections } from '@datapilot/db';
import { chat, EventType } from '@tanstack/ai';
import { and, asc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { forbidden, notFound, parseId } from '../access/errors.ts';
import {
  changeOrganization,
  type Db,
  type Executor,
  requireWorkspace,
  type Tx,
} from '../access/load.ts';
import { recordAudit } from '../audit/index.ts';
import { AppError } from '../errors.ts';
import { decryptSecret, encryptSecret } from '../secrets/index.ts';
import { recordUsage } from '../usage/index.ts';
import type { ModelDeps } from './deps.ts';

export * from './deps.ts';

type Connection = typeof providerConnections.$inferSelect;
type Choice = typeof modelChoices.$inferSelect;

export const keyContext = (connectionId: string) => `provider-connection:${connectionId}`;

/** Connections and the organization's choice belong to its owners and admins. */
function requireModelAdmin(actor: Actor): void {
  if (actor.organizationRole === 'member') throw forbidden();
}

/** A key shorter than this gives away too much in its last four characters. */
const TAIL_FROM = 16;

/**
 * Everything about a connection except its key and the ciphertext, but for the key's last four
 * characters, by which its owner knows it. These are for the organization's admins only.
 */
function details(deps: ModelDeps, connection: Connection) {
  const { id, name, provider, baseUrl, keyCiphertext, createdAt } = connection;
  let keyTail: string | null = null;
  let keyUnreadable = false;
  if (keyCiphertext) {
    try {
      const key = decryptSecret(deps.keyring, keyCiphertext, keyContext(id));
      if (key.length >= TAIL_FROM) keyTail = key.slice(-4);
    } catch {
      keyUnreadable = true;
    }
  }
  const hasKey = keyCiphertext !== null;
  return { id, name, provider, baseUrl, hasKey, keyTail, keyUnreadable, createdAt };
}

const platformProviders = (deps: ModelDeps) =>
  MODEL_PROVIDERS.filter((provider) => deps.platform[provider] !== undefined);

const connectionsOf = (db: Executor, organizationId: string) =>
  db
    .select()
    .from(providerConnections)
    .where(eq(providerConnections.organizationId, organizationId))
    .orderBy(asc(providerConnections.createdAt));

async function requireConnection(db: Executor, actor: Actor, id: string): Promise<Connection> {
  const [found] = await db
    .select()
    .from(providerConnections)
    .where(
      and(
        eq(providerConnections.id, parseId(id)),
        eq(providerConnections.organizationId, actor.organizationId),
      ),
    );
  if (!found) throw notFound();
  return found;
}

export async function listProviderConnections(deps: ModelDeps, actor: Actor) {
  requireModelAdmin(actor);
  return {
    connections: (await connectionsOf(deps.db, actor.organizationId)).map((found) =>
      details(deps, found),
    ),
    platform: platformProviders(deps),
    suggestedModels: SUGGESTED_MODELS,
  };
}

/** A user's server address is refused when saved, and checked again each time it is dialled. */
async function checkAddress(deps: ModelDeps, baseUrl: string): Promise<void> {
  try {
    await resolveAddress(new URL(baseUrl).hostname, await deps.network());
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    if (error.code === 'address_refused') {
      throw new AppError(
        422,
        'ADDRESS_REFUSED',
        'DataPilot is not allowed to connect to this address. The operator can allow it.',
      );
    }
    throw new AppError(422, 'ADDRESS_UNREACHABLE', 'This server name cannot be found');
  }
}

const audit = (tx: Tx, actor: Actor, id: string, action: string, changedFields?: string[]) =>
  recordAudit(tx, actor, {
    targetType: 'provider_connection',
    targetId: id,
    action,
    changedFields,
  });

export async function createProviderConnection(
  deps: ModelDeps,
  actor: Actor,
  input: ProviderConnectionInput,
) {
  requireModelAdmin(actor);
  if (input.baseUrl) await checkAddress(deps, input.baseUrl);
  return changeOrganization(deps.db, actor, async (tx, current) => {
    requireModelAdmin(current);
    const id = randomUUID();
    const { apiKey, ...fields } = input;
    const [created] = await tx
      .insert(providerConnections)
      .values({
        ...fields,
        id,
        organizationId: current.organizationId,
        keyCiphertext: apiKey ? encryptSecret(deps.keyring, apiKey, keyContext(id)) : null,
      })
      .returning();
    if (!created) throw new Error('provider connection was not inserted');
    await audit(tx, current, id, 'provider_connection.created', Object.keys(input));
    return details(deps, created);
  });
}

export async function updateProviderConnection(
  deps: ModelDeps,
  actor: Actor,
  id: string,
  input: ProviderConnectionUpdateInput,
) {
  requireModelAdmin(actor);
  const before = await requireConnection(deps.db, actor, id);
  if (input.baseUrl !== undefined) {
    if (before.provider !== 'ollama') {
      throw new AppError(422, 'NO_BASE_URL', 'This provider has no server address to set');
    }
    await checkAddress(deps, input.baseUrl);
  }
  if (input.apiKey === null && before.provider !== 'ollama') {
    throw new AppError(422, 'KEY_REQUIRED', 'This provider needs a key');
  }
  return changeOrganization(deps.db, actor, async (tx, current) => {
    requireModelAdmin(current);
    const found = await requireConnection(tx, current, id);
    const { apiKey, name, baseUrl } = input;
    const changed = Object.keys(input).filter(
      (key) => input[key as keyof typeof input] !== undefined,
    );
    if (changed.length === 0) return details(deps, found);
    const moves =
      baseUrl !== undefined && new URL(baseUrl).origin !== new URL(found.baseUrl ?? '').origin;
    // The saved key must not be sent to a server it was not entered for.
    if (moves && found.keyCiphertext && apiKey === undefined) {
      throw new AppError(400, 'KEY_REQUIRED', 'Enter the key again to change the server');
    }
    const [updated] = await tx
      .update(providerConnections)
      .set({
        name,
        baseUrl,
        keyCiphertext:
          apiKey === undefined
            ? undefined
            : apiKey === null
              ? null
              : encryptSecret(deps.keyring, apiKey, keyContext(found.id)),
      })
      .where(eq(providerConnections.id, found.id))
      .returning();
    if (!updated) throw notFound();
    await audit(tx, current, found.id, 'provider_connection.updated', changed);
    return details(deps, updated);
  });
}

export function deleteProviderConnection(db: Db, actor: Actor, id: string) {
  return changeOrganization(db, actor, async (tx, current) => {
    requireModelAdmin(current);
    const found = await requireConnection(tx, current, id);
    const [used] = await tx
      .select({ id: modelChoices.id })
      .from(modelChoices)
      .where(eq(modelChoices.connectionId, found.id))
      .limit(1);
    if (used) {
      throw new AppError(
        409,
        'CONNECTION_IN_USE',
        'A model choice still uses this connection. Change that choice first.',
      );
    }
    await tx.delete(providerConnections).where(eq(providerConnections.id, found.id));
    await audit(tx, current, found.id, 'provider_connection.deleted');
  });
}

const reference = (row: Choice): ConnectionRef =>
  row.connectionId
    ? { connectionId: row.connectionId }
    : { platform: row.platformProvider as ModelProvider };

const entry = (row: Choice): ModelChoiceEntry => ({
  connection: reference(row),
  model: row.model,
});

const inScope = (organizationId: string, workspaceId: string | null) =>
  and(
    eq(modelChoices.organizationId, organizationId),
    workspaceId === null
      ? isNull(modelChoices.workspaceId)
      : eq(modelChoices.workspaceId, workspaceId),
  );

const rowsFor = (db: Executor, organizationId: string, workspaceId: string | null) =>
  db
    .select()
    .from(modelChoices)
    .where(
      workspaceId === null
        ? inScope(organizationId, null)
        : or(inScope(organizationId, null), inScope(organizationId, workspaceId)),
    )
    .orderBy(asc(modelChoices.position));

/** The choice of one scope: its default, and the tasks that have their own. */
function choiceOf(rows: Choice[], workspaceId: string | null) {
  const own = rows.filter((row) => row.workspaceId === workspaceId);
  const of = (task: ModelTask | null) => own.filter((row) => row.task === task).map(entry);
  return {
    default: of(null),
    tasks: Object.fromEntries(MODEL_TASKS.map((task) => [task, of(task)])),
  };
}

/**
 * The models for a task, in order. The workspace's choice comes before the organization's, and in
 * each the choice for the task before the default.
 */
function effective(rows: Choice[], workspaceId: string | null, task: ModelTask | null): Choice[] {
  for (const scope of [workspaceId, null]) {
    for (const wanted of [task, null]) {
      const found = rows.filter((row) => row.workspaceId === scope && row.task === wanted);
      if (found.length > 0) return found;
    }
  }
  return [];
}

export async function getOrganizationModelChoice(db: Db, actor: Actor) {
  requireModelAdmin(actor);
  return choiceOf(await rowsFor(db, actor.organizationId, null), null);
}

/** For a workspace admin: its own choice, what applies per task, and what can be chosen. */
export async function getWorkspaceModelChoice(deps: ModelDeps, actor: Actor, workspaceId: string) {
  const workspace = await requireWorkspace(deps.db, actor, workspaceId, 'workspace.manage');
  const rows = await rowsFor(deps.db, actor.organizationId, workspace.id);
  return {
    choice: choiceOf(rows, workspace.id),
    effective: Object.fromEntries(
      MODEL_TASKS.map((task) => [task, effective(rows, workspace.id, task).map(entry)]),
    ),
    // Names only: the address and the key of a connection are for the organization's admins.
    connections: (await connectionsOf(deps.db, actor.organizationId)).map(
      ({ id, name, provider }) => ({ id, name, provider }),
    ),
    platform: platformProviders(deps),
    suggestedModels: SUGGESTED_MODELS,
  };
}

/** Replaces the choice of one scope and task. No `task` is the default; no entries removes it. */
export function setModelChoice(
  deps: ModelDeps,
  actor: Actor,
  scope: { workspaceId?: string; task?: ModelTask },
  entries: ModelChoiceEntry[],
) {
  return changeOrganization(deps.db, actor, async (tx, current) => {
    let workspaceId: string | null = null;
    if (scope.workspaceId === undefined) requireModelAdmin(current);
    else {
      const found = await requireWorkspace(tx, current, scope.workspaceId, 'workspace.manage');
      workspaceId = found.id;
    }
    const task = scope.task ?? null;
    const rows = [];
    for (const [position, { connection, model }] of entries.entries()) {
      const row = {
        organizationId: current.organizationId,
        workspaceId,
        task,
        position,
        model,
      };
      if ('connectionId' in connection) {
        // T4: a connection named in a body must be one of this organization.
        const found = await requireConnection(tx, current, connection.connectionId);
        rows.push({ ...row, connectionId: found.id });
      } else {
        if (!deps.platform[connection.platform]) {
          throw new AppError(422, 'NOT_OFFERED', 'The platform does not offer this provider');
        }
        rows.push({ ...row, platformProvider: connection.platform });
      }
    }
    await tx
      .delete(modelChoices)
      .where(
        and(
          inScope(current.organizationId, workspaceId),
          task === null ? isNull(modelChoices.task) : eq(modelChoices.task, task),
        ),
      );
    if (rows.length > 0) await tx.insert(modelChoices).values(rows);
    await recordAudit(tx, current, {
      targetType: 'model_choice',
      targetId: workspaceId ?? current.organizationId,
      workspaceId: workspaceId ?? undefined,
      action: 'model_choice.updated',
      changedFields: [task ?? 'default'],
    });
  });
}

function candidate(deps: ModelDeps, row: Choice, connection?: Connection): Candidate | undefined {
  const { model } = row;
  if (connection) {
    const { id, provider, baseUrl, keyCiphertext } = connection;
    return {
      provider,
      model,
      async adapter() {
        let apiKey: string | undefined;
        try {
          if (keyCiphertext) apiKey = decryptSecret(deps.keyring, keyCiphertext, keyContext(id));
        } catch {
          throw new ModelError('auth_failed');
        }
        return createModelAdapter({
          provider,
          model,
          apiKey,
          baseUrl: baseUrl ?? undefined,
          network: baseUrl ? await deps.network() : undefined,
        });
      },
    };
  }
  const provider = row.platformProvider;
  const access = provider && deps.platform[provider];
  // The operator may have withdrawn a provider since it was chosen.
  if (!provider || !access) return undefined;
  // The operator set this address, so it is not checked against the network policy.
  return { provider, model, adapter: () => createModelAdapter({ provider, model, ...access }) };
}

/**
 * The model adapter of an agent run, with its fallbacks. The actor must be able to run queries in
 * the workspace.
 */
export async function modelsForRun(
  deps: ModelDeps,
  actor: Actor,
  workspaceId: string,
  task: ModelTask,
  routing?: RoutingOptions,
) {
  const workspace = await requireWorkspace(deps.db, actor, workspaceId, 'query.run');
  const rows = effective(
    await rowsFor(deps.db, actor.organizationId, workspace.id),
    workspace.id,
    task,
  );
  const connections = new Map(
    (await connectionsOf(deps.db, actor.organizationId)).map((found) => [found.id, found]),
  );
  const candidates = rows
    .map((row) => candidate(deps, row, connections.get(row.connectionId ?? '')))
    .filter((found) => found !== undefined);
  if (candidates.length === 0) {
    throw new AppError(409, 'NO_MODEL', 'No model is chosen. Ask an administrator to choose one.');
  }
  return createRoutedAdapter(candidates, routing);
}

/** Tests cost money and reach outside, so an organization gets only a few each minute. */
const TESTS_PER_MINUTE = 5;
const TEST_TIMEOUT_MS = 20_000;
const TEST_ACTIONS = ['provider_connection.tested'];

/** The smallest answer every API accepts, under the name each one gives the cap. */
const OUTPUT_CAP: Record<ModelProvider, Record<string, unknown>> = {
  anthropic: { max_tokens: 16 },
  openai: { max_output_tokens: 16 },
  gemini: { maxOutputTokens: 16 },
  openrouter: { maxCompletionTokens: 16 },
  ollama: { options: { num_predict: 16 } },
};

export type ModelTestResult = { ok: true } | { ok: false; code: ModelErrorCode };

async function ping(
  found: Candidate,
  timeoutMs: number,
  onUsage: (usage: { promptTokens: number; completionTokens: number }) => Promise<void>,
): Promise<ModelTestResult> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  const failed = (code: ModelErrorCode): ModelTestResult => ({
    ok: false,
    code: abort.signal.aborted ? 'timeout' : code,
  });
  try {
    for await (const event of chat({
      adapter: await found.adapter(),
      threadId: randomUUID(),
      messages: [{ role: 'user', content: 'Reply with OK.' }],
      modelOptions: OUTPUT_CAP[found.provider] as never,
      abortController: abort,
      middleware: [{ onUsage: (_, usage) => onUsage(usage) }],
    })) {
      if (event.type === EventType.RUN_ERROR) {
        return failed(((event as { code?: string }).code ?? 'failed') as ModelErrorCode);
      }
    }
    return abort.signal.aborted ? failed('timeout') : { ok: true };
  } catch (error) {
    return failed(error instanceof ModelError ? error.code : 'failed');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One small request to one model, with no fallback. The organization's choice is tested by its
 * owners and admins, a workspace's by whoever manages that workspace.
 */
export async function testModel(
  deps: ModelDeps,
  actor: Actor,
  scope: { workspaceId?: string },
  { connection, model }: ModelChoiceEntry,
  { timeoutMs = TEST_TIMEOUT_MS } = {},
): Promise<ModelTestResult> {
  // The entry is written under the organization's lock, so that two requests cannot both take
  // the last test of the minute. The provider is called after the lock is given back.
  const found = await changeOrganization(deps.db, actor, async (tx, current) => {
    let workspaceId: string | undefined;
    if (scope.workspaceId === undefined) requireModelAdmin(current);
    else {
      workspaceId = (await requireWorkspace(tx, current, scope.workspaceId, 'workspace.manage')).id;
    }
    let saved: Connection | undefined;
    let platformProvider: ModelProvider | null = null;
    if ('connectionId' in connection) {
      saved = await requireConnection(tx, current, connection.connectionId);
    } else {
      platformProvider = connection.platform;
      if (!deps.platform[platformProvider]) {
        throw new AppError(422, 'NOT_OFFERED', 'The platform does not offer this provider');
      }
    }
    const recent = await tx
      .select({ id: auditEntries.id })
      .from(auditEntries)
      .where(
        and(
          eq(auditEntries.organizationId, current.organizationId),
          inArray(auditEntries.action, TEST_ACTIONS),
          gt(auditEntries.createdAt, sql`clock_timestamp() - interval '1 minute'`),
        ),
      )
      .limit(TESTS_PER_MINUTE);
    if (recent.length >= TESTS_PER_MINUTE) {
      throw new AppError(429, 'TOO_MANY_REQUESTS', 'Too many tests. Try again in a minute.');
    }
    await recordAudit(tx, current, {
      targetType: 'provider_connection',
      targetId: saved?.id ?? `platform:${platformProvider}`,
      workspaceId,
      action: 'provider_connection.tested',
    });
    const row = { model, platformProvider } as Choice;
    const chosen = candidate(deps, row, saved);
    return chosen && { candidate: chosen, workspaceId };
  });
  if (!found) throw new Error('no model to test');
  const sourceId = randomUUID();
  return ping(found.candidate, timeoutMs, (usage) =>
    recordUsage(deps.db, {
      organizationId: actor.organizationId,
      workspaceId: found.workspaceId ?? null,
      userId: actor.userId,
      kind: 'model_test',
      sourceId,
      provider: found.candidate.provider,
      model,
      inputTokens: usage.promptTokens,
      outputTokens: usage.completionTokens,
    }),
  );
}

/**
 * What answers in a workspace, for anyone in it. Names only: no address, key or connection id.
 */
export async function currentModel(deps: ModelDeps, actor: Actor, workspaceId: string) {
  const workspace = await requireWorkspace(deps.db, actor, workspaceId, 'knowledge.view');
  const rows = await rowsFor(deps.db, actor.organizationId, workspace.id);
  const connections = new Map(
    (await connectionsOf(deps.db, actor.organizationId)).map((found) => [found.id, found]),
  );
  const named = (task: ModelTask | null) =>
    effective(rows, workspace.id, task).flatMap((row) => {
      const saved = connections.get(row.connectionId ?? '');
      const found = candidate(deps, row, saved);
      return found
        ? [{ provider: found.provider, model: found.model, connectionName: saved?.name ?? null }]
        : [];
    });
  const tasks = Object.fromEntries(MODEL_TASKS.map((task) => [task, named(task)])) as Record<
    ModelTask,
    ReturnType<typeof named>
  >;
  const chosen = Object.values(tasks).some((list) => list.length > 0);
  // What a task without a choice of its own uses.
  return { chosen, default: named(null), tasks };
}
