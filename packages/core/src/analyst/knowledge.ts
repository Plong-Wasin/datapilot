// The analyst's knowledge tools. It reads what is approved (K8) and may propose (K2): nothing
// here makes a version the one in use. Text of an item goes to the model under `data` (K6), and
// the stored transcript keeps only the ids of it.
import { knowledgeContentInput, knowledgeType } from '@datapilot/contracts';
import { knowledgeVersions } from '@datapilot/db';
import { count, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { RunTool, ToolContext } from '../agent-runs/tools.ts';
import type { DataDeps } from '../data-sources/index.ts';
import { AppError } from '../errors.ts';
import { conflictsOf } from '../knowledge/conflicts.ts';
import { referencedSource } from '../knowledge/content.ts';
import { proposeKnowledge, proposeKnowledgeUpdate } from '../knowledge/propose.ts';
import { entriesOf, type KnowledgeView, readKnowledge, retrievableOf } from '../knowledge/read.ts';
import { TOOL_VERSION, tool, words } from './tool.ts';

/** The most items one search names. */
const ITEMS_PER_SEARCH = 200;
const EXCERPT_CHARS = 200;
const MAX_PROPOSALS = 3;

const forgetText = (output: object) => ({
  v: TOOL_VERSION,
  omitted: 'Call again to read the current knowledge.',
  versionIds: (output as { versionIds: string[] }).versionIds,
});

const { details, references } = knowledgeContentInput.shape;
const proposal = {
  title: z.string().min(1).max(200),
  body: z.string().max(20_000).describe('Markdown without links or images'),
  details: details.describe('metric: sql, unit. query: sql. relationship: from, to'),
  references: references.describe('Tables and columns it speaks about'),
  resultIds: z.array(z.string()).max(20).optional().describe('Query results it rests on'),
  reason: z.string().max(2000).optional().describe('Why it should be kept'),
  impact: z.string().max(2000).optional().describe('What it changes in answers'),
  confidence: z.enum(['low', 'medium', 'high']),
};

export function knowledgeTools(
  data: DataDeps,
  /** The execution behind a result of this conversation that the actor can read. */
  executionOf: (context: ToolContext, resultId: string) => Promise<string>,
): RunTool[] {
  const { db } = data;

  /** What an answer may rest on now, with the content of each version in use. */
  function inUse(views: KnowledgeView[], dataSourceId?: string) {
    return retrievableOf(entriesOf(views, dataSourceId)).flatMap((entry) => {
      const version = views
        .find((view) => view.item.id === entry.id)
        ?.versions.find((each) => each.id === entry.versionId);
      return version ? [{ entry, version }] : [];
    });
  }

  const read = (context: ToolContext) => readKnowledge(db, context.actor, context.workspaceId);

  type Found = ReturnType<typeof inUse>;

  /** Told before the model is shown these, so that a later run can check them again. */
  async function seen(context: ToolContext, found: Found) {
    await context.addSeenTables(
      found.flatMap(({ version }) =>
        version.references.map(({ dataSourceId, schema, table }) => ({
          dataSourceId,
          schema,
          name: table,
        })),
      ),
    );
    await context.addSeenKnowledge(found.map(({ version }) => version.id));
  }

  const named = ({ entry, version }: Found[number]) => ({
    itemId: entry.id,
    versionId: version.id,
    type: entry.type,
    title: entry.title,
    scope: entry.dataSourceId ? 'data source' : entry.workspaceId ? 'workspace' : 'organization',
    ...(entry.dataSourceId && { dataSourceId: entry.dataSourceId }),
    ...(entry.overriddenFor.length > 0 && { overriddenFor: entry.overriddenFor }),
    ...(entry.narrowerWaits.length > 0 && { narrowerWaits: entry.narrowerWaits }),
  });

  /** What each item disagrees with, by item id. */
  async function disagreements(views: KnowledgeView[]) {
    const { conflicts } = await conflictsOf(data, views);
    const marks = new Map<string, { itemId?: string; reason: string }[]>();
    for (const { reason, items } of conflicts) {
      for (const { itemId } of items) {
        // Without another item, it is the database that the item disagrees with.
        const others = items.filter((other) => other.itemId !== itemId);
        marks.set(itemId, [
          ...(marks.get(itemId) ?? []),
          ...(others.length
            ? others.map((other) => ({ itemId: other.itemId, reason }))
            : [{ reason }]),
        ]);
      }
    }
    return marks;
  }

  /** A run proposes a few times at most: a person has to read each one. */
  async function mayPropose(context: ToolContext) {
    const [made] = await db
      .select({ proposals: count() })
      .from(knowledgeVersions)
      .where(eq(knowledgeVersions.agentRunId, context.runId));
    if ((made?.proposals ?? 0) >= MAX_PROPOSALS) {
      throw new AppError(429, 'PROPOSAL_LIMIT', `This run has made ${MAX_PROPOSALS} proposals.`);
    }
  }

  async function content(
    context: ToolContext,
    {
      resultIds = [],
      ...given
    }: Omit<z.infer<z.ZodObject<typeof proposal>>, 'references'> &
      Partial<Pick<z.infer<z.ZodObject<typeof proposal>>, 'references'>>,
  ) {
    const queryExecutionIds: string[] = [];
    for (const id of resultIds) queryExecutionIds.push(await executionOf(context, id));
    return { ...given, evidence: { queryExecutionIds } };
  }

  const sent = (made: { id: string; versionId: string }) => ({
    itemId: made.id,
    versionId: made.versionId,
    note: 'It waits for a person to review it. Do not use it as approved.',
  });

  return [
    tool({
      name: 'search_knowledge',
      description:
        'Find approved definitions, metrics, rules and known queries. Returns those that match, and the titles of all others. An item with conflictsWith disagrees with another item or with the database: when you would use it, first ask the member which applies.',
      inputSchema: z.object({ query: z.string().max(1000), dataSourceId: z.string().optional() }),
      remember: forgetText,
      run: async ({ query, dataSourceId }, context) => {
        const terms = words(query);
        if (dataSourceId !== undefined) {
          await referencedSource(data, context.actor, context, dataSourceId);
        }
        const views = await read(context);
        const scored = inUse(views, dataSourceId).map((found) => {
          const text = `${found.entry.title} ${found.version.body}`.toLowerCase();
          return { ...found, score: terms.filter((term) => text.includes(term)).length };
        });
        const shown = scored.sort((a, b) => b.score - a.score).slice(0, ITEMS_PER_SEARCH);
        await seen(context, shown);
        const marks = await disagreements(views);
        const marked = (each: Found[number]) => ({
          ...named(each),
          ...(marks.has(each.entry.id) && { conflictsWith: marks.get(each.entry.id) }),
        });
        return {
          versionIds: shown.map(({ version }) => version.id),
          data: {
            matching: shown
              .filter((each) => each.score > 0)
              .map((each) => ({
                ...marked(each),
                excerpt: each.version.body.slice(0, EXCERPT_CHARS),
              })),
            others: shown.filter((each) => each.score === 0).map(marked),
          },
        };
      },
    }),
    tool({
      name: 'get_knowledge',
      description: 'The full text of knowledge items, by itemId. Read one before you use it.',
      inputSchema: z.object({ itemIds: z.array(z.string()).min(1).max(10) }),
      remember: forgetText,
      run: async ({ itemIds }, context) => {
        const found = inUse(await read(context)).filter(({ entry }) => itemIds.includes(entry.id));
        await seen(context, found);
        for (const { version } of found) await context.addKnowledgeVersion(version.id);
        return {
          versionIds: found.map(({ version }) => version.id),
          data: {
            items: found.map((each) => ({
              ...named(each),
              body: each.version.body,
              details: each.version.details,
              references: each.version.references,
            })),
            notAvailable: itemIds.filter((id) => !found.some(({ entry }) => entry.id === id)),
          },
        };
      },
    }),
    tool({
      name: 'propose_knowledge',
      description:
        'Propose a new knowledge item for this workspace, or for one data source. A person reviews it.',
      inputSchema: z.object({
        type: knowledgeType,
        dataSourceId: z.string().optional(),
        ...proposal,
      }),
      run: async ({ type, dataSourceId, ...given }, context) => {
        await mayPropose(context);
        const made = await proposeKnowledge(
          data,
          context.actor,
          context.workspaceId,
          { type, dataSourceId, ...(await content(context, given)) },
          { agentRunId: context.runId },
        );
        return sent(made);
      },
    }),
    tool({
      name: 'propose_knowledge_update',
      description:
        'Propose a new version of an approved item, from the versionId you read. Give its whole content. A person reviews it.',
      inputSchema: z.object({
        itemId: z.string(),
        versionId: z.string(),
        ...proposal,
        // Left out, those of the version it is made from are kept.
        references: references.removeDefault().optional(),
      }),
      run: async ({ itemId, versionId, ...given }, context) => {
        await mayPropose(context);
        const made = await proposeKnowledgeUpdate(
          data,
          context.actor,
          context.workspaceId,
          itemId,
          versionId,
          await content(context, given),
          { agentRunId: context.runId },
        );
        return sent(made);
      },
    }),
  ];
}
