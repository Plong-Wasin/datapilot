// A person saying that what was approved still holds: its data source was pointed to another
// database, which is often the same one moved, or a column it names was removed (K12). Nothing
// is rewritten and no version is made (K1).
import {
  type KnowledgeConfirmAllInput,
  type KnowledgeConfirmInput,
  knowledgeConfirmAllInput,
  knowledgeConfirmInput,
} from '@datapilot/contracts';
import { knowledgeVersions } from '@datapilot/db';
import { eq, sql } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { changeOrganization, type Db, requireWorkspace, type Tx } from '../access/load.ts';
import { recordAudit } from '../audit/index.ts';
import { AppError } from '../errors.ts';
import { parse, referencedSource } from './content.ts';
import { findItem, type KnowledgeItem, readKnowledge, requireScope, viewItem } from './read.ts';

async function record(
  tx: Tx,
  actor: Actor,
  item: KnowledgeItem,
  versionId: string,
  missing?: string[],
) {
  await tx
    .update(knowledgeVersions)
    .set({
      confirmedByUserId: actor.userId,
      confirmedAt: sql`clock_timestamp()`,
      ...(missing?.length && {
        confirmedMissing: sql`${knowledgeVersions.confirmedMissing} || ${JSON.stringify(missing)}::jsonb`,
      }),
    })
    .where(eq(knowledgeVersions.id, versionId));
  await recordAudit(tx, actor, {
    action: 'knowledge.confirmed',
    targetType: 'knowledge_item',
    targetId: item.id,
    workspaceId: item.workspaceId ?? undefined,
    changedFields: ['confirmed'],
  });
}

const moved = () =>
  new AppError(409, 'KNOWLEDGE_MOVED', 'This changed since you read it. Read it again.');

/** One item, as the version in use that the approver read. */
export function confirmKnowledge(
  db: Db,
  actor: Actor,
  workspaceId: string | undefined,
  itemId: string,
  input: KnowledgeConfirmInput,
) {
  const { versionId, repointedAt } = parse(knowledgeConfirmInput, input);
  return changeOrganization(db, actor, async (tx, current) => {
    await requireScope(tx, current, workspaceId, 'knowledge.approve');
    const item = await findItem(tx, current, workspaceId, itemId);
    const view = await viewItem(tx, current, item);
    if (item.state !== 'active' || item.approvedVersionId !== versionId) throw moved();
    const about = [
      ...(item.dataSourceId ? [item.dataSourceId] : []),
      ...view.current.references.map((reference) => reference.dataSourceId),
    ];
    const moving = about.some((id) => {
      const now = view.sources.get(id)?.repointedAt?.toISOString() ?? null;
      return repointedAt[id] !== now;
    });
    if (moving) throw moved();
    await record(tx, current, item, versionId, view.missing);
    return { id: item.id, versionId };
  });
}

/**
 * Every item of the workspace that answers use again once this data source is vouched for. One
 * that also speaks about another data source that moved, or names a removed column, is left to
 * be confirmed by itself: a person has to look at those.
 */
export function confirmDataSourceKnowledge(
  db: Db,
  actor: Actor,
  workspaceId: string,
  dataSourceId: string,
  input: KnowledgeConfirmAllInput,
) {
  const { repointedAt } = parse(knowledgeConfirmAllInput, input);
  return changeOrganization(db, actor, async (tx, current) => {
    await requireWorkspace(tx, current, workspaceId, 'knowledge.approve');
    const source = await referencedSource(
      { db: tx as unknown as Db },
      current,
      { workspaceId },
      dataSourceId,
    );
    if ((source.repointedAt?.toISOString() ?? null) !== repointedAt) throw moved();
    const found = (await readKnowledge(tx, current, workspaceId)).filter(
      (view) =>
        view.item.workspaceId !== null &&
        view.item.state === 'active' &&
        !view.hidden &&
        !view.needsReview &&
        view.moved.length === 1 &&
        view.moved[0] === source.id,
    );
    for (const { item } of found) {
      await record(tx, current, item, item.approvedVersionId as string);
    }
    return { count: found.length };
  });
}
