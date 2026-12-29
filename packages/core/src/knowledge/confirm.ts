// A person saying that what was approved still holds: its data source was pointed to another
// database, which is often the same one moved, or a column it names was removed (K12). Nothing
// is rewritten and no version is made (K1).
import { type KnowledgeConfirmInput, knowledgeConfirmInput } from '@datapilot/contracts';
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

/** One item, as the version in use that the approver read. */
export function confirmKnowledge(
  db: Db,
  actor: Actor,
  workspaceId: string | undefined,
  itemId: string,
  input: KnowledgeConfirmInput,
) {
  const { versionId } = parse(knowledgeConfirmInput, input);
  return changeOrganization(db, actor, async (tx, current) => {
    await requireScope(tx, current, workspaceId, 'knowledge.approve');
    const item = await findItem(tx, current, workspaceId, itemId);
    const view = await viewItem(tx, current, item);
    if (item.state !== 'active' || item.approvedVersionId !== versionId) {
      throw new AppError(409, 'KNOWLEDGE_MOVED', 'This changed since you read it. Read it again.');
    }
    await record(tx, current, item, versionId, view.missing);
    return { id: item.id, versionId };
  });
}

/**
 * Every item of the workspace that is not used because this data source moved. One that also
 * speaks about another data source that moved is left to be confirmed by itself, and so is a
 * removed column: a person has to look at those.
 */
export function confirmDataSourceKnowledge(
  db: Db,
  actor: Actor,
  workspaceId: string,
  dataSourceId: string,
) {
  return changeOrganization(db, actor, async (tx, current) => {
    await requireWorkspace(tx, current, workspaceId, 'knowledge.approve');
    const source = await referencedSource(
      { db: tx as unknown as Db },
      current,
      { workspaceId },
      dataSourceId,
    );
    const found = (await readKnowledge(tx, current, workspaceId)).filter(
      ({ item, hidden, moved }) =>
        item.workspaceId !== null &&
        item.state === 'active' &&
        !hidden &&
        moved.length === 1 &&
        moved[0] === source.id,
    );
    for (const { item } of found) {
      await record(tx, current, item, item.approvedVersionId as string);
    }
    return { count: found.length };
  });
}
