// What the form holds, and how it becomes the content the API takes.
import { type KnowledgeType, knowledgeContentInput } from '@datapilot/contracts';
import type { Version } from './api';
import type { Details } from './content-view';

export type Reference = { dataSourceId: string; schema: string; table: string; column?: string };
export type Pair = { from: string; to: string };

export type Draft = {
  type: KnowledgeType;
  /** `organization`, `workspace` or a data source's id. */
  where: string;
  title: string;
  body: string;
  unit: string;
  sql: string;
  tables: Reference[];
  /** The two tables of a relationship, as `key` makes them. */
  from: string;
  to: string;
  pairs: Pair[];
  /** Kept as they came: a person's edit does not rewrite why something was proposed. */
  evidence: Record<string, unknown>;
  reason?: string;
  impact?: string;
};

export const key = (schema: string, table: string) => JSON.stringify([schema, table]);
export const named = (value: string) => JSON.parse(value) as [schema: string, table: string];

export const isSource = (where: string) => where !== 'organization' && where !== 'workspace';

export const emptyDraft = (where: string): Draft => ({
  type: 'term',
  where,
  title: '',
  body: '',
  unit: '',
  sql: '',
  tables: [],
  from: '',
  to: '',
  pairs: [{ from: '', to: '' }],
  evidence: {},
});

export function draftOf(type: KnowledgeType, where: string, version: Version): Draft {
  const details = version.details as Details;
  const { from, to } = details;
  // The columns of a relationship are added again from its two sides.
  const joined = new Set(
    [from, to].flatMap((side) =>
      (side?.columns ?? []).map((column) => `${side?.schema}.${side?.table}.${column}`),
    ),
  );
  return {
    ...emptyDraft(where),
    type,
    title: version.title,
    body: version.body,
    unit: details.unit ?? '',
    sql: details.sql ?? '',
    // Columns found in the SQL are found again from the SQL.
    tables: version.references.filter(
      (each) => !each.fromSql && !joined.has(`${each.schema}.${each.table}.${each.column}`),
    ),
    from: from ? key(from.schema, from.table) : '',
    to: to ? key(to.schema, to.table) : '',
    pairs: from?.columns.map((column, index) => ({
      from: column,
      to: to?.columns[index] ?? '',
    })) ?? [{ from: '', to: '' }],
    evidence: version.evidence as Record<string, unknown>,
    reason: version.reason ?? undefined,
    impact: version.impact ?? undefined,
  };
}

/** What a type and a place do not have is left out, whatever the form still holds. */
export function contentOf(draft: Draft) {
  const source = isSource(draft.where);
  const organization = draft.where === 'organization';
  const side = (table: string, columns: string[]) => {
    const [schema, name] = named(table);
    return { schema, table: name, columns };
  };
  return {
    title: draft.title.trim(),
    body: draft.body,
    details: {
      ...(draft.type === 'metric' && draft.unit.trim() && { unit: draft.unit.trim() }),
      ...(source &&
        (draft.type === 'metric' || draft.type === 'query') &&
        draft.sql.trim() && { sql: draft.sql }),
      ...(source &&
        draft.type === 'relationship' && {
          from: side(
            draft.from,
            draft.pairs.map((pair) => pair.from),
          ),
          to: side(
            draft.to,
            draft.pairs.map((pair) => pair.to),
          ),
        }),
    },
    references: organization ? [] : draft.tables,
    evidence: organization ? {} : draft.evidence,
    reason: draft.reason,
    impact: draft.impact,
  };
}

export type Problems = Partial<Record<'title' | 'body' | 'sql' | 'join', 'required' | 'links'>>;

export function problemsOf(draft: Draft): Problems {
  const found: Problems = {};
  if (!draft.title.trim()) found.title = 'required';
  if (!draft.body.trim()) found.body = 'required';
  else if (!knowledgeContentInput.shape.body.safeParse(draft.body).success) found.body = 'links';
  if (draft.type === 'query' && (!isSource(draft.where) || !draft.sql.trim())) {
    found.sql = 'required';
  }
  if (
    draft.type === 'relationship' &&
    (!isSource(draft.where) ||
      !draft.from ||
      !draft.to ||
      draft.pairs.some((pair) => !pair.from || !pair.to))
  ) {
    found.join = 'required';
  }
  return found;
}
