// What AI may do to knowledge: propose (K2). A run and a discovery both come through here.
import {
  type KnowledgeContentInput,
  type KnowledgeType,
  knowledgeContentInput,
} from '@datapilot/contracts';
import { knowledgeItems, knowledgeVersions } from '@datapilot/db';
import { and, eq, isNull } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { changeOrganization, type Db, type Executor, type Tx } from '../access/load.ts';
import { recordAudit } from '../audit/index.ts';
import { allowedObjects, type DataDeps } from '../data-sources/index.ts';
import { AppError } from '../errors.ts';
import { checkContent, parse, type Reference, referencedSource, type Scope } from './content.ts';
import { findItem, normaliseTitle, requireScope, versionsOf, viewItem } from './read.ts';

export type ProposalContent = KnowledgeContentInput & { confidence: 'low' | 'medium' | 'high' };
/** Which agent run or discovery made it. */
export type ProposalSource = { agentRunId: string } | { discoveryId: string };

// Does not say which: the item may be one the member cannot see.
const known = () =>
  new AppError(
    409,
    'KNOWLEDGE_KNOWN',
    'This is already known, waiting for review, or was turned down. Do not propose it again.',
  );

type Described = {
  title: string;
  details: unknown;
  references: Pick<Reference, 'schema' | 'table' | 'column'>[];
};
type Side = { schema: string; table: string; columns: string[] };

/**
 * What a version is about, whatever its words: its title, and for a relationship or a table the
 * object it describes.
 */
function subjects(type: KnowledgeType, { title, details, references }: Described): string[] {
  const found = [`title ${normaliseTitle(title)}`];
  const { from, to } = details as { from?: Side; to?: Side };
  if (type === 'relationship' && from && to) {
    // The pairs in any order, and from either end.
    const pairs = from.columns.map((column, index) =>
      [
        JSON.stringify([from.schema, from.table, column]),
        JSON.stringify([to.schema, to.table, to.columns[index]]),
      ].sort(),
    );
    found.push(`object ${JSON.stringify(pairs.map((pair) => pair.join()).sort())}`);
  }
  if (type === 'table' && references.length > 0) {
    const objects = references.map((each) =>
      JSON.stringify([each.schema, each.table, each.column ?? null]),
    );
    found.push(`object ${JSON.stringify(objects.sort())}`);
  }
  return found;
}

/** Content a model wrote: checked like a person's, and about allowed tables only, for anyone. */
async function checkProposal(
  deps: DataDeps,
  actor: Actor,
  scope: Scope,
  type: KnowledgeType,
  { confidence, ...content }: ProposalContent,
) {
  const stored = await checkContent(
    deps,
    actor,
    scope,
    type,
    parse(knowledgeContentInput, content),
  );
  const sources = new Set(stored.references.map((each) => each.dataSourceId));
  for (const id of sources) {
    const allowed = await allowedObjects(deps.db, id);
    const closed = stored.references.find(
      (each) =>
        each.dataSourceId === id &&
        !allowed.some((table) => table.schema === each.schema && table.name === each.table),
    );
    if (closed) {
      const name = `${closed.schema}.${closed.table}`;
      throw new AppError(422, 'KNOWLEDGE_REFERENCE', `"${name}" is not in the latest schema`);
    }
  }
  return { ...stored, confidence };
}

type Checked = Awaited<ReturnType<typeof checkProposal>>;

async function insertProposal(
  tx: Tx,
  actor: Actor,
  item: typeof knowledgeItems.$inferSelect,
  number: number,
  checked: Checked,
  source: ProposalSource,
) {
  const [version] = await tx
    .insert(knowledgeVersions)
    .values({
      ...checked,
      ...source,
      organizationId: item.organizationId,
      itemId: item.id,
      number,
      status: 'pending',
      origin: 'ai',
      authorUserId: actor.userId,
    })
    .returning({ id: knowledgeVersions.id });
  if (!version) throw new Error('knowledge version was not inserted');
  await recordAudit(tx, actor, {
    action: 'knowledge.proposed',
    targetType: 'knowledge_item',
    targetId: item.id,
    workspaceId: item.workspaceId ?? undefined,
    changedFields: ['title', 'body', 'details', 'references'],
  });
  return { id: item.id, versionId: version.id };
}

/** What every item of this scope is about, whatever became of it. */
export async function knownSubjects(
  db: Executor,
  actor: Actor,
  scope: Scope & { workspaceId: string | null },
  type?: KnowledgeType,
): Promise<Set<string>> {
  const versions = await db
    .select({
      type: knowledgeItems.type,
      title: knowledgeVersions.title,
      details: knowledgeVersions.details,
      references: knowledgeVersions.references,
    })
    .from(knowledgeVersions)
    .innerJoin(knowledgeItems, eq(knowledgeItems.id, knowledgeVersions.itemId))
    .where(
      and(
        eq(knowledgeItems.organizationId, actor.organizationId),
        eq(knowledgeItems.workspaceId, scope.workspaceId as string),
        scope.dataSourceId
          ? eq(knowledgeItems.dataSourceId, scope.dataSourceId)
          : isNull(knowledgeItems.dataSourceId),
        type ? eq(knowledgeItems.type, type) : undefined,
      ),
    );
  return new Set(
    versions.flatMap((version) =>
      subjects(version.type, version as Described).map((subject) => `${version.type} ${subject}`),
    ),
  );
}

/**
 * Proposes a new item for a workspace or one of its data sources, never for the organization.
 * Refused when its subject is in any item there, whatever became of that one.
 */
export async function proposeKnowledge(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string,
  input: ProposalContent & { type: KnowledgeType; dataSourceId?: string },
  source: ProposalSource,
  /** From `knownSubjects`, for a caller that proposes many at once. */
  loaded?: Set<string>,
) {
  const { type, dataSourceId, ...content } = input;
  await requireScope(deps.db, actor, workspaceId, 'knowledge.write');
  const scope: Scope = { workspaceId, dataSourceId: dataSourceId ?? null };
  if (dataSourceId !== undefined) await referencedSource(deps, actor, scope, dataSourceId);
  const checked = await checkProposal(deps, actor, scope, type, content);

  return changeOrganization(deps.db, actor, async (tx, current) => {
    await requireScope(tx, current, workspaceId, 'knowledge.write');
    const taken = loaded ?? (await knownSubjects(tx, current, scope, type));
    const wanted = subjects(type, checked).map((subject) => `${type} ${subject}`);
    if (wanted.some((subject) => taken.has(subject))) throw known();
    const [item] = await tx
      .insert(knowledgeItems)
      .values({
        ...scope,
        organizationId: current.organizationId,
        type,
        subject: normaliseTitle(checked.title),
      })
      .returning();
    if (!item) throw new Error('knowledge item was not inserted');
    const made = await insertProposal(tx, current, item, 1, checked, source);
    for (const subject of wanted) loaded?.add(subject);
    return made;
  });
}

/**
 * What the writer of the base version named. A column that is gone since is left out, its table
 * is kept; what the SQL reads is found again from the new SQL.
 */
async function keptReferences(db: Db, item: { id: string }, versionId: string) {
  const versions = (await versionsOf(db, [item.id])).get(item.id) ?? [];
  const base = versions.find((version) => version.id === versionId);
  const allowed = new Map<string, Awaited<ReturnType<typeof allowedObjects>>>();
  const kept: Reference[] = [];
  for (const { fromSql, column, ...reference } of base?.references ?? []) {
    if (fromSql) continue;
    const objects =
      allowed.get(reference.dataSourceId) ?? (await allowedObjects(db, reference.dataSourceId));
    allowed.set(reference.dataSourceId, objects);
    const table = objects.find(
      (each) => each.schema === reference.schema && each.name === reference.table,
    );
    const gone = table && column && !table.columns.some((each) => each.name === column);
    kept.push({ ...reference, ...(column && !gone && { column }) });
  }
  return kept;
}

/**
 * Proposes a new version of an approved item of the workspace, made from the version it names.
 * Refused while another proposal waits, or when one made from the same version was turned down.
 */
export async function proposeKnowledgeUpdate(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string,
  itemId: string,
  basedOnVersionId: string,
  content: ProposalContent,
  source: ProposalSource,
) {
  const read = async (tx: Tx, as: Actor) => {
    await requireScope(tx, as, workspaceId, 'knowledge.write');
    const item = await findItem(tx, as, workspaceId, itemId);
    await viewItem(tx, as, item);
    if (item.state !== 'active' || item.approvedVersionId !== basedOnVersionId) {
      throw new AppError(409, 'KNOWLEDGE_MOVED', 'This changed since you read it. Read it again.');
    }
    return item;
  };
  const before = await deps.db.transaction((tx) => read(tx, actor));
  const references =
    content.references ?? (await keptReferences(deps.db, before, basedOnVersionId));
  const checked = await checkProposal(deps, actor, before, before.type, {
    ...content,
    references,
  });

  return changeOrganization(deps.db, actor, async (tx, current) => {
    const item = await read(tx, current);
    const versions = (await versionsOf(tx, [item.id])).get(item.id) ?? [];
    const base = versions.find((version) => version.id === basedOnVersionId);
    const since = versions.filter((version) => version.number > (base?.number ?? 0));
    if (since.some((each) => each.origin === 'ai' && each.status !== 'superseded')) throw known();
    const next = Math.max(0, ...versions.map((version) => version.number)) + 1;
    // One still waiting was made from an older version than this: it gives way.
    await tx
      .update(knowledgeVersions)
      .set({ status: 'superseded' })
      .where(
        and(
          eq(knowledgeVersions.itemId, item.id),
          eq(knowledgeVersions.origin, 'ai'),
          eq(knowledgeVersions.status, 'pending'),
        ),
      );
    return insertProposal(tx, current, item, next, checked, source);
  });
}
