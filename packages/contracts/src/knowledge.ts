import { z } from 'zod';

export const knowledgeType = z.enum([
  'table',
  'relationship',
  'term',
  'rule',
  'metric',
  'query',
  'quality',
  'analysis',
]);

/** What happens to what was written: kept as a draft, sent for review, or approved at once. */
export const knowledgeSave = z.enum(['draft', 'submit', 'approve']);

const name = z.string().min(1).max(128);
const tableReference = z.object({
  /** Defaults to the item's data source. */
  dataSourceId: z.string().optional(),
  schema: name,
  table: name,
  column: name.optional(),
});

const columns = z.object({ schema: name, table: name, columns: z.array(name).min(1).max(32) });
const statement = z.string().min(1).max(100_000);

/** Only `metric`, `relationship` and `query` have details; the core checks them by type. */
const details = z.object({
  sql: statement.optional(),
  unit: z.string().trim().max(50).optional(),
  from: columns.optional(),
  to: columns.optional(),
});

// Markdown is shown as text, so no link or image may hide in it: `[a](b)`, `![a](b)`,
// reference links, HTML tags, autolinks and bare addresses.
const LINKS = /!\[|\]\(|\]\[|^\s*\[[^\]]+\]:|<\/?[a-z][^<>]*>|\b(?:https?|ftp|mailto):|\bwww\./im;

const note = z.string().trim().max(2000);

const content = {
  title: z.string().trim().min(1).max(200),
  body: z
    .string()
    .max(20_000)
    .refine((body) => !LINKS.test(body), 'Links and images are not allowed'),
  details: details.default({}),
  references: z.array(tableReference).max(100).default([]),
  evidence: z
    .object({
      queryExecutionIds: z.array(z.string()).max(20).optional(),
      tables: z.array(tableReference).max(100).optional(),
      note: note.optional(),
    })
    .default({}),
  reason: note.optional(),
  impact: note.optional(),
};

export const knowledgeContentInput = z.object(content);
export const knowledgeVersionInput = z.object({ ...content, save: knowledgeSave });
export const knowledgeItemInput = knowledgeVersionInput.extend({
  type: knowledgeType,
  /** Without it the item belongs to the workspace, or to the organization. */
  dataSourceId: z.string().optional(),
});
export const knowledgeApproveInput = z.object({
  /** The approved version the reviewer compared with, `null` when there was none. */
  approvedVersionId: z.string().nullable(),
  /** The reviewer's own wording, saved as a version of its own. */
  edit: knowledgeContentInput.optional(),
});
export const knowledgeRejectInput = z.object({ note: note.optional() });
export const knowledgeRestoreInput = z.object({ save: knowledgeSave.default('draft') });
export const knowledgeListInput = z.object({
  type: knowledgeType.optional(),
  /** Part of a title. */
  q: z.string().max(200).optional(),
  /** Narrows a workspace's list to what applies to this data source. */
  dataSourceId: z.string().optional(),
});

export type ConflictItem = { itemId: string; versionId: string; title: string };

/** Approved items that disagree. Each join is its pairs, `schema.table.column = …`. */
export type KnowledgeConflict = { dataSourceId: string; items: ConflictItem[] } & (
  | { reason: 'metric_sql'; differs: { sql: string[] } }
  | { reason: 'relationship_columns'; differs: { joins: string[][] } }
  | { reason: 'foreign_key'; differs: { joins: string[][]; declared: string[] } }
);

/** A narrower item used in place of a wider one of the same title (K8). */
export type KnowledgeOverride = {
  item: { itemId: string; title: string };
  overrides: { itemId: string; title: string };
  /** `null` when it overrides in the whole workspace. */
  dataSourceId: string | null;
};

export type KnowledgeConflicts = {
  conflicts: KnowledgeConflict[];
  overrides: KnowledgeOverride[];
};

export type KnowledgeType = z.infer<typeof knowledgeType>;
export type KnowledgeSave = z.infer<typeof knowledgeSave>;
export type TableReference = z.infer<typeof tableReference>;
export type KnowledgeContentInput = z.input<typeof knowledgeContentInput>;
export type KnowledgeItemInput = z.input<typeof knowledgeItemInput>;
export type KnowledgeVersionInput = z.input<typeof knowledgeVersionInput>;
export type KnowledgeApproveInput = z.input<typeof knowledgeApproveInput>;
export type KnowledgeListInput = z.input<typeof knowledgeListInput>;
