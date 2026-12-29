import { auditEntries } from '@datapilot/db';
import { and, desc, eq } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { type Db, requireOrganization, requireWorkspace, type Tx } from '../access/load.ts';

export type AuditChange = {
  action: string;
  targetType:
    | 'organization'
    | 'member'
    | 'workspace'
    | 'invitation'
    | 'data_source'
    | 'provider_connection'
    | 'model_choice'
    | 'knowledge_item'
    | 'knowledge_discovery'
    | 'answer_feedback'
    | 'report'
    | 'query_result'
    | 'usage_price';
  targetId: string;
  workspaceId?: string;
  /** Field names only: values, secrets included, never reach the audit log. */
  changedFields?: string[];
};

/** Takes a transaction, so an entry cannot exist without its change, nor a change without it. */
export async function recordAudit(tx: Tx, actor: Actor, change: AuditChange): Promise<void> {
  await tx.insert(auditEntries).values({
    ...change,
    changedFields: change.changedFields ?? [],
    organizationId: actor.organizationId,
    actorUserId: actor.userId,
  });
}

/** Newest first. Without a workspace it is the whole organization's log. */
export async function listAudit(db: Db, actor: Actor, workspaceId?: string) {
  if (workspaceId === undefined) requireOrganization(actor, 'audit.view');
  else await requireWorkspace(db, actor, workspaceId, 'audit.view');
  return db
    .select()
    .from(auditEntries)
    .where(
      and(
        eq(auditEntries.organizationId, actor.organizationId),
        workspaceId === undefined ? undefined : eq(auditEntries.workspaceId, workspaceId),
      ),
    )
    .orderBy(desc(auditEntries.id))
    .limit(200);
}
