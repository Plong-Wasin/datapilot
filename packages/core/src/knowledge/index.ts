import {
  type KnowledgeApproveInput,
  type KnowledgeContentInput,
  type KnowledgeItemInput,
  type KnowledgeRead,
  type KnowledgeSave,
  type KnowledgeType,
  type KnowledgeVersionInput,
  knowledgeApproveInput,
  knowledgeContentInput,
  knowledgeItemInput,
  knowledgeRejectInput,
  knowledgeRestoreInput,
  knowledgeVersionInput,
} from '@datapilot/contracts';
import { knowledgeItems, knowledgeVersions } from '@datapilot/db';
import { and, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Actor } from '../access/access.ts';
import { notFound } from '../access/errors.ts';
import { changeOrganization, type Db, type Tx } from '../access/load.ts';
import { recordAudit } from '../audit/index.ts';
import type { DataDeps } from '../data-sources/index.ts';
import { AppError } from '../errors.ts';
import { checkContent, parse, referencedSource, type Scope } from './content.ts';
import {
  findItem,
  type KnowledgeItem,
  type KnowledgeVersion,
  normaliseTitle,
  requireScope,
  versionsOf,
  viewItem,
} from './read.ts';

export { confirmDataSourceKnowledge, confirmKnowledge } from './confirm.ts';
export { findKnowledgeConflicts } from './conflicts.ts';
export type { Reference } from './content.ts';
export { getAnswerKnowledge, keepExample } from './correct.ts';
export {
  type ProposalContent,
  type ProposalSource,
  proposeKnowledge,
  proposeKnowledgeUpdate,
} from './propose.ts';
export {
  getKnowledge,
  getKnowledgeVersion,
  type KnowledgeItem,
  type KnowledgeVersion,
  listKnowledge,
  normaliseTitle,
  retrievableKnowledge,
} from './read.ts';

const moved = () =>
  new AppError(409, 'KNOWLEDGE_MOVED', 'This changed since you read it. Read it again.');

const waiting = (itemId: string, versionId: string) =>
  new AppError(409, 'KNOWLEDGE_PENDING', 'Another version of this item is waiting', {
    itemId,
    versionId,
  });

const active = (item: KnowledgeItem) => {
  if (item.state === 'deprecated') {
    throw new AppError(409, 'KNOWLEDGE_DEPRECATED', 'Make this item active again first');
  }
};

const FIELDS = ['title', 'body', 'details', 'references'];

const audit = (
  tx: Tx,
  actor: Actor,
  item: KnowledgeItem,
  action: string,
  changedFields: string[] = [],
) =>
  recordAudit(tx, actor, {
    action: `knowledge.${action}`,
    targetType: 'knowledge_item',
    targetId: item.id,
    workspaceId: item.workspaceId ?? undefined,
    changedFields,
  });

/** K11: one item in use or in the making per type, scope and normalised title. */
async function refuseConflict(
  tx: Tx,
  actor: Actor,
  item: Scope & { id?: string; organizationId: string; type: KnowledgeType },
  titles: string[],
) {
  const rows = await tx
    .select({ item: knowledgeItems, title: knowledgeVersions.title })
    .from(knowledgeItems)
    .innerJoin(knowledgeVersions, eq(knowledgeVersions.itemId, knowledgeItems.id))
    .where(
      and(
        eq(knowledgeItems.organizationId, item.organizationId),
        item.workspaceId
          ? eq(knowledgeItems.workspaceId, item.workspaceId)
          : isNull(knowledgeItems.workspaceId),
        item.dataSourceId
          ? eq(knowledgeItems.dataSourceId, item.dataSourceId)
          : isNull(knowledgeItems.dataSourceId),
        eq(knowledgeItems.type, item.type),
        eq(knowledgeItems.state, 'active'),
        inArray(knowledgeVersions.status, ['draft', 'pending', 'approved']),
      ),
    );
  const wanted = new Set(titles.map(normaliseTitle));
  const other = rows.find(
    (row) => row.item.id !== item.id && wanted.has(normaliseTitle(row.title)),
  );
  if (other) {
    // One the actor cannot see is not named.
    const seen = await viewItem(tx, actor, other.item).catch(() => undefined);
    throw new AppError(
      409,
      'KNOWLEDGE_CONFLICT',
      'An item with this title already exists here',
      seen && { itemId: other.item.id },
    );
  }
}

const statusOf = { draft: 'draft', submit: 'pending', approve: 'approved' } as const;

// The database's clock, which `repointed_at` is compared with.
const now = () => sql`clock_timestamp()`;

const reviewed = (actor: Actor) => ({ reviewerUserId: actor.userId, reviewedAt: now() });

/** Makes a version the one in use. The one before it is kept, superseded (K1). */
async function use(tx: Tx, item: KnowledgeItem, versionId: string, title: string) {
  await tx
    .update(knowledgeItems)
    .set({ approvedVersionId: versionId, subject: normaliseTitle(title) })
    .where(eq(knowledgeItems.id, item.id));
}

const supersede = (tx: Tx, versionId: string) =>
  tx
    .update(knowledgeVersions)
    .set({ status: 'superseded' })
    .where(eq(knowledgeVersions.id, versionId));

type Stored = Awaited<ReturnType<typeof checkContent>>;

async function insertVersion(
  tx: Tx,
  item: KnowledgeItem,
  number: number,
  values: Stored &
    Partial<Omit<typeof knowledgeVersions.$inferInsert, 'reviewedAt'>> & {
      authorUserId: string;
      origin: 'person' | 'ai';
      reviewedAt?: SQL;
    },
) {
  const [version] = await tx
    .insert(knowledgeVersions)
    .values({ ...values, organizationId: item.organizationId, itemId: item.id, number })
    .returning();
  if (!version) throw new Error('knowledge version was not inserted');
  return version;
}

const needed = (save: KnowledgeSave) =>
  save === 'approve' ? ('knowledge.approve' as const) : ('knowledge.write' as const);

/**
 * A new item with its first version, in the workspace, one of its data sources, or without
 * `workspaceId` in the organization.
 */
export async function createKnowledge(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string | undefined,
  input: KnowledgeItemInput,
  /** The run of the answer a person kept it from. */
  from?: { agentRunId: string },
) {
  const { type, dataSourceId, save, ...content } = parse(knowledgeItemInput, input);
  // Checked before anything is read: a refusal must not describe a schema the actor cannot see.
  await requireScope(deps.db, actor, workspaceId, needed(save));
  const scope: Scope = {
    workspaceId: workspaceId ?? null,
    dataSourceId: dataSourceId ?? null,
  };
  if (dataSourceId !== undefined) await referencedSource(deps, actor, scope, dataSourceId);
  const stored = await checkContent(deps, actor, scope, type, content);

  return changeOrganization(deps.db, actor, async (tx, current) => {
    await requireScope(tx, current, workspaceId, needed(save));
    const place = { ...scope, organizationId: current.organizationId, type };
    await refuseConflict(tx, current, place, [stored.title]);
    const [item] = await tx
      .insert(knowledgeItems)
      .values({ ...place, subject: normaliseTitle(stored.title) })
      .returning();
    if (!item) throw new Error('knowledge item was not inserted');
    const version = await insertVersion(tx, item, 1, {
      ...stored,
      ...from,
      origin: 'person',
      authorUserId: current.userId,
      status: statusOf[save],
      ...(save === 'approve' && reviewed(current)),
    });
    if (save === 'approve') await use(tx, item, version.id, stored.title);
    await audit(tx, current, item, 'created', FIELDS);
    return { id: item.id, versionId: version.id };
  });
}

/** The item and its versions, for a write by someone who can still see it. */
async function forWrite(
  tx: Tx,
  actor: Actor,
  workspaceId: string | undefined,
  itemId: string,
  permission: 'knowledge.write' | 'knowledge.approve',
) {
  await requireScope(tx, actor, workspaceId, permission);
  const item = await findItem(tx, actor, workspaceId, itemId);
  const view = await viewItem(tx, actor, item);
  const versions = (await versionsOf(tx, [item.id])).get(item.id) ?? [];
  /** A version the actor may see, else 404. */
  const version = (versionId: string): KnowledgeVersion => {
    const found = versions.find((each) => each.id === versionId);
    if (!found || !view.versions.some((each) => each.id === versionId)) throw notFound();
    return found;
  };
  const next = Math.max(0, ...versions.map((each) => each.number)) + 1;
  return { item, versions, version, next };
}

/** A person's open version of an item: a draft, or one waiting for review. */
const openVersion = (versions: KnowledgeVersion[]) =>
  versions.find(
    (each) => each.origin === 'person' && (each.status === 'draft' || each.status === 'pending'),
  );

/** Refuses a write by someone who has not seen what is there now. */
function requireRead(item: KnowledgeItem, versions: KnowledgeVersion[], read: KnowledgeRead) {
  const open = openVersion(versions);
  if (
    item.approvedVersionId !== read.approvedVersionId ||
    open?.id !== read.openVersion?.id ||
    open?.updatedAt.toISOString() !== read.openVersion?.updatedAt
  ) {
    throw moved();
  }
  return open;
}

/**
 * A person's edit. A draft is changed in place by its author only: anyone else's save is a new
 * version that supersedes it, so its text stays in the history. A version that waits for review
 * never changes: its author replaces it, and anyone else is told to wait for it.
 */
export async function saveKnowledgeVersion(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string | undefined,
  itemId: string,
  input: KnowledgeVersionInput,
) {
  const { save, read, ...content } = parse(knowledgeVersionInput, input);
  const before = await deps.db.transaction((tx) =>
    forWrite(tx, actor, workspaceId, itemId, needed(save)),
  );
  const stored = await checkContent(deps, actor, before.item, before.item.type, content);

  return changeOrganization(deps.db, actor, async (tx, current) => {
    const { item, versions, next } = await forWrite(tx, current, workspaceId, itemId, needed(save));
    active(item);
    const open = requireRead(item, versions, read);
    if (open?.status === 'pending' && open.authorUserId !== current.userId) {
      throw waiting(item.id, open.id);
    }
    await refuseConflict(tx, current, item, [stored.title]);
    const values = {
      ...stored,
      authorUserId: current.userId,
      status: statusOf[save],
      ...(save === 'approve' && reviewed(current)),
    };
    if (save === 'approve' && item.approvedVersionId) await supersede(tx, item.approvedVersionId);
    let versionId: string;
    if (open?.status === 'draft' && open.authorUserId === current.userId) {
      versionId = open.id;
      await tx
        .update(knowledgeVersions)
        .set({ ...values, updatedAt: now() })
        .where(eq(knowledgeVersions.id, open.id));
    } else {
      if (open) await supersede(tx, open.id);
      versionId = (await insertVersion(tx, item, next, { ...values, origin: 'person' })).id;
    }
    if (save === 'approve') await use(tx, item, versionId, stored.title);
    else if (!item.approvedVersionId) {
      await tx
        .update(knowledgeItems)
        .set({ subject: normaliseTitle(stored.title) })
        .where(eq(knowledgeItems.id, item.id));
    }
    await audit(tx, current, item, 'version_saved', FIELDS);
    return { id: item.id, versionId };
  });
}

export function submitKnowledgeVersion(
  db: Db,
  actor: Actor,
  workspaceId: string | undefined,
  itemId: string,
  versionId: string,
) {
  return changeOrganization(db, actor, async (tx, current) => {
    const found = await forWrite(tx, current, workspaceId, itemId, 'knowledge.write');
    const version = found.version(versionId);
    active(found.item);
    if (version.status !== 'draft') throw moved();
    await tx
      .update(knowledgeVersions)
      .set({ status: 'pending', updatedAt: now() })
      .where(eq(knowledgeVersions.id, version.id));
    await audit(tx, current, found.item, 'submitted', ['status']);
    return { id: found.item.id, versionId: version.id };
  });
}

/**
 * A person's decision that a version is true (K2): it takes a person's request, never a run. It
 * names the version read and the approved one it was compared with, and answers 409 when either
 * has moved. The reviewer's own wording becomes a version of its own, recorded as theirs (K3).
 */
export async function approveKnowledgeVersion(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string | undefined,
  itemId: string,
  versionId: string,
  input: KnowledgeApproveInput,
) {
  const { approvedVersionId, edit } = parse(knowledgeApproveInput, input);
  let stored: Stored | undefined;
  if (edit) {
    const before = await deps.db.transaction((tx) =>
      forWrite(tx, actor, workspaceId, itemId, 'knowledge.approve'),
    );
    // The proposal's evidence and reasons stay its own.
    const { evidence, reason, impact } = before.version(versionId);
    stored = await checkContent(deps, actor, before.item, before.item.type, {
      ...edit,
      evidence: evidence as z.output<typeof knowledgeContentInput>['evidence'],
      reason: reason ?? undefined,
      impact: impact ?? undefined,
    });
  }

  return changeOrganization(deps.db, actor, async (tx, current) => {
    const found = await forWrite(tx, current, workspaceId, itemId, 'knowledge.approve');
    const { item } = found;
    const version = found.version(versionId);
    active(item);
    if (version.status !== 'pending' || item.approvedVersionId !== approvedVersionId) {
      throw moved();
    }
    const title = stored?.title ?? version.title;
    await refuseConflict(tx, current, item, [title]);
    if (item.approvedVersionId) await supersede(tx, item.approvedVersionId);
    let approved = version.id;
    if (stored) {
      await supersede(tx, version.id);
      const { authorUserId, origin, agentRunId, discoveryId, confidence } = version;
      approved = (
        await insertVersion(tx, item, found.next, {
          ...stored,
          authorUserId,
          origin,
          agentRunId,
          discoveryId,
          confidence,
          status: 'approved',
          reviewerEdited: true,
          ...reviewed(current),
        })
      ).id;
    } else {
      await tx
        .update(knowledgeVersions)
        .set({ status: 'approved', ...reviewed(current) })
        .where(eq(knowledgeVersions.id, version.id));
    }
    await use(tx, item, approved, title);
    await audit(tx, current, item, 'approved', stored ? FIELDS : ['status']);
    return { id: item.id, versionId: approved };
  });
}

/** Sends a waiting version back with a note. Anyone who may write can start again from it. */
export function rejectKnowledgeVersion(
  db: Db,
  actor: Actor,
  workspaceId: string | undefined,
  itemId: string,
  versionId: string,
  input: { note?: string },
) {
  const { note } = parse(knowledgeRejectInput, input);
  return changeOrganization(db, actor, async (tx, current) => {
    const found = await forWrite(tx, current, workspaceId, itemId, 'knowledge.approve');
    const version = found.version(versionId);
    if (version.status !== 'pending') throw moved();
    await tx
      .update(knowledgeVersions)
      .set({ status: 'rejected', reviewNote: note ?? null, ...reviewed(current) })
      .where(eq(knowledgeVersions.id, version.id));
    await audit(tx, current, found.item, 'rejected', ['status']);
    return { id: found.item.id, versionId: version.id };
  });
}

/** A new version with the content of an old one. History is never rewritten (K4). */
export async function restoreKnowledgeVersion(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string | undefined,
  itemId: string,
  versionId: string,
  input: { save?: KnowledgeSave; read: KnowledgeRead },
) {
  const { save, read } = parse(knowledgeRestoreInput, input);
  const before = await deps.db.transaction((tx) =>
    forWrite(tx, actor, workspaceId, itemId, needed(save)),
  );
  const { title, body, details, references, evidence, reason, impact } = before.version(versionId);
  const stored = await checkContent(
    deps,
    actor,
    before.item,
    before.item.type,
    parse(knowledgeContentInput, {
      title,
      body,
      details,
      // Those its SQL reads are found again.
      references: references.filter((each) => !each.fromSql),
      evidence,
      reason: reason ?? undefined,
      impact: impact ?? undefined,
    } as KnowledgeContentInput),
  );

  return changeOrganization(deps.db, actor, async (tx, current) => {
    const found = await forWrite(tx, current, workspaceId, itemId, needed(save));
    const { item } = found;
    const old = found.version(versionId);
    active(item);
    if (old.status === 'draft' || old.status === 'pending') throw moved();
    // One sent back says in its note what to change. One rejected is finished with.
    if (old.status === 'rejected' && !old.reviewNote) {
      throw new AppError(409, 'KNOWLEDGE_REJECTED', 'It was rejected: write it anew instead');
    }
    const open = requireRead(item, found.versions, read);
    if (open) throw waiting(item.id, open.id);
    await refuseConflict(tx, current, item, [stored.title]);
    if (save === 'approve' && item.approvedVersionId) await supersede(tx, item.approvedVersionId);
    const version = await insertVersion(tx, item, found.next, {
      ...stored,
      origin: 'person',
      authorUserId: current.userId,
      status: statusOf[save],
      ...(save === 'approve' && reviewed(current)),
    });
    if (save === 'approve') await use(tx, item, version.id, stored.title);
    await audit(tx, current, item, 'restored', FIELDS);
    return { id: item.id, versionId: version.id };
  });
}

/** K13: only an item that was never approved can be deleted. */
export function deleteKnowledge(
  db: Db,
  actor: Actor,
  workspaceId: string | undefined,
  itemId: string,
) {
  return changeOrganization(db, actor, async (tx, current) => {
    const { item } = await forWrite(tx, current, workspaceId, itemId, 'knowledge.approve');
    if (item.approvedVersionId) {
      throw new AppError(409, 'KNOWLEDGE_APPROVED', 'It was approved once: deprecate it instead');
    }
    await tx.delete(knowledgeItems).where(eq(knowledgeItems.id, item.id));
    await audit(tx, current, item, 'deleted');
  });
}

/** An approved item that is no longer true. Its waiting versions are rejected (K13). */
export function deprecateKnowledge(
  db: Db,
  actor: Actor,
  workspaceId: string | undefined,
  itemId: string,
) {
  return changeOrganization(db, actor, async (tx, current) => {
    const { item } = await forWrite(tx, current, workspaceId, itemId, 'knowledge.approve');
    if (!item.approvedVersionId) {
      throw new AppError(409, 'KNOWLEDGE_NOT_APPROVED', 'It was never approved: delete it instead');
    }
    if (item.state === 'deprecated') return;
    await tx
      .update(knowledgeItems)
      .set({ state: 'deprecated' })
      .where(eq(knowledgeItems.id, item.id));
    await tx
      .update(knowledgeVersions)
      .set({ status: 'rejected', ...reviewed(current) })
      .where(and(eq(knowledgeVersions.itemId, item.id), eq(knowledgeVersions.status, 'pending')));
    await audit(tx, current, item, 'deprecated', ['state']);
  });
}

export function reactivateKnowledge(
  db: Db,
  actor: Actor,
  workspaceId: string | undefined,
  itemId: string,
) {
  return changeOrganization(db, actor, async (tx, current) => {
    const { item, versions } = await forWrite(
      tx,
      current,
      workspaceId,
      itemId,
      'knowledge.approve',
    );
    if (item.state === 'active') return;
    const titles = versions
      .filter((each) => ['draft', 'pending', 'approved'].includes(each.status))
      .map((each) => each.title);
    await refuseConflict(tx, current, item, titles);
    await tx.update(knowledgeItems).set({ state: 'active' }).where(eq(knowledgeItems.id, item.id));
    await audit(tx, current, item, 'reactivated', ['state']);
  });
}
