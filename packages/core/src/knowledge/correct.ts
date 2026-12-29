// What a reader finds under their answer: the definitions it rests on, the proposals the run
// made, and what the answer said, to correct a definition on the spot. Saving a correction is
// the ordinary save of a version or item: it approves only for who may approve.
import { type Element, isElement, validateProgram } from '@datapilot/answer-ui';
import { knowledgeItems, knowledgeVersions } from '@datapilot/db';
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import type { Db } from '../access/load.ts';
import { getRun } from '../agent-runs/index.ts';
import { AppError } from '../errors.ts';
import { getKnowledge } from './read.ts';

const said = ({ typeName, props }: Element): string[] => {
  if (typeName === 'Text') return [String(props.text)];
  if (typeName === 'InsightCard') return [String(props.title), String(props.text)];
  return Array.isArray(props.children) ? props.children.filter(isElement).flatMap(said) : [];
};

/** The words of an answer, without its numbers: those live in results. */
function statementOf(program: string | null) {
  const checked = program ? validateProgram(program) : undefined;
  return checked?.ok ? said(checked.root).join('\n') : '';
}

export async function getAnswerKnowledge(db: Db, actor: Actor, workspaceId: string, runId: string) {
  // The author of the conversation only, while they may query; else 404 or 403.
  const run = await getRun(db, actor, workspaceId, runId);
  const rows = await db
    .select({
      versionId: knowledgeVersions.id,
      agentRunId: knowledgeVersions.agentRunId,
      itemId: knowledgeItems.id,
      workspaceId: knowledgeItems.workspaceId,
    })
    .from(knowledgeVersions)
    .innerJoin(knowledgeItems, eq(knowledgeItems.id, knowledgeVersions.itemId))
    .where(
      and(
        eq(knowledgeItems.organizationId, actor.organizationId),
        or(
          inArray(knowledgeVersions.id, run.knowledgeVersionIds),
          eq(knowledgeVersions.agentRunId, run.id),
        ),
      ),
    )
    .orderBy(asc(knowledgeVersions.createdAt));

  /** The item and this version of it as the actor may see them now, if they may. */
  async function open({ itemId, versionId, workspaceId: at }: (typeof rows)[number]) {
    const item = await getKnowledge(db, actor, at ?? undefined, itemId).catch((error) => {
      if (error instanceof AppError && error.status === 404) return undefined;
      throw error;
    });
    const version = item?.versions.find((each) => each.id === versionId);
    return item && version && !version.hidden ? { item, version } : undefined;
  }

  const byVersion = new Map(rows.map((row) => [row.versionId, row]));
  const used = [];
  for (const id of run.knowledgeVersionIds) {
    const row = byVersion.get(id);
    const found = row && (await open(row));
    if (!found) continue;
    const { item, version } = found;
    const deprecated = item.state === 'deprecated';
    used.push({
      itemId: item.id,
      versionId: id,
      type: item.type,
      title: version.title,
      workspaceId: item.workspaceId,
      dataSourceId: item.dataSourceId,
      approvedByName: version.reviewerName,
      approvedAt: version.reviewedAt,
      deprecated,
      changed: deprecated || item.approvedVersionId !== id,
    });
  }

  const proposals = [];
  for (const row of rows.filter((each) => each.agentRunId === run.id)) {
    const found = await open(row);
    if (!found) continue;
    proposals.push({
      itemId: found.item.id,
      versionId: found.version.id,
      title: found.version.title,
      status: found.version.status,
    });
  }

  return {
    used,
    // Used, and closed to the reader since: said to exist, never named.
    unseen: run.knowledgeVersionIds.length - used.length,
    proposals,
    statement: statementOf(run.answer),
  };
}
