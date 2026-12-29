/**
 * What a statement says, apart from how it is written: the guard's parse tree without positions,
 * quoting, table aliases and the names of its result columns. Two statements with one shape ask
 * for the same thing. It errs towards one shape, and decides nothing about what may run.
 */
import { parse } from 'libpg-query';
import { parseTsql } from './tsql/client.ts';
import type { GuardOptions } from './types.ts';

type Node = Record<string, unknown>;

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const NOISE = new Set(['location', 'stmt_location', 'stmt_len', 'QuoteType', 'Count']);
const PARENTHESES = new Set(['ParenthesisExpression', 'BooleanParenthesisExpression']);

/** Without noise. SQL Server takes names in any case, so they are compared in lower case. */
function clean(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clean);
  if (!isNode(value)) return value;
  if (PARENTHESES.has(value.$type as string)) return clean(value.Expression);
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !NOISE.has(key))
      .map(([key, each]) => [
        key,
        value.$type === 'Identifier' && key === 'Value' ? String(each).toLowerCase() : clean(each),
      ]),
  );
}

function each(value: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) each(item, visit);
  } else if (isNode(value)) {
    visit(value);
    for (const item of Object.values(value)) each(item, visit);
  }
}

/** A table named in FROM: what it is called there, and how to take its alias away. */
interface Source {
  table: string;
  alias: string;
  unalias: () => void;
}

/** The last parts of a column name, and how to write the shorter or plainer one. */
interface Column {
  parts: unknown[];
  set: (parts: unknown[]) => void;
}

interface Dialect {
  source: (node: Node) => Source | undefined;
  column: (node: Node) => Column | undefined;
  text: (part: unknown) => string | undefined;
  part: (text: string) => unknown;
}

const postgres: Dialect = {
  source(node) {
    const range = node.RangeVar as Node | undefined;
    // Without a schema it names a WITH query, not a table.
    if (!range?.schemaname) return undefined;
    const table = `${range.schemaname}.${range.relname}`;
    const alias = (range.alias as Node | undefined)?.aliasname as string | undefined;
    return {
      table,
      alias: alias ?? (range.relname as string),
      unalias: () => delete range.alias,
    };
  },
  column(node) {
    const ref = node.ColumnRef as Node | undefined;
    if (!ref) return undefined;
    return { parts: ref.fields as unknown[], set: (parts) => (ref.fields = parts) };
  },
  text: (part) => ((part as Node).String as Node | undefined)?.sval as string | undefined,
  part: (text) => ({ String: { sval: text } }),
};

const tsql: Dialect = {
  source(node) {
    if (node.$type !== 'NamedTableReference') return undefined;
    const name = node.SchemaObject as Node;
    const schema = (name.SchemaIdentifier as Node | undefined)?.Value;
    if (!schema) return undefined;
    const base = (name.BaseIdentifier as Node).Value as string;
    return {
      table: `${schema}.${base}`,
      alias: ((node.Alias as Node | undefined)?.Value as string | undefined) ?? base,
      unalias: () => delete node.Alias,
    };
  },
  column(node) {
    if (node.$type !== 'ColumnReferenceExpression') return undefined;
    const name = node.MultiPartIdentifier as Node | undefined;
    if (!name) return undefined;
    return {
      parts: name.Identifiers as unknown[],
      set: (parts) => (name.Identifiers = parts),
    };
  },
  text: (part) => (part as Node).Value as string | undefined,
  part: (text) => ({ $type: 'Identifier', Value: text }),
};

/**
 * With one table, a column needs no qualifier. With more, a qualifier is the table it stands for,
 * unless that table is joined to itself.
 */
function plainNames(tree: unknown, dialect: Dialect): void {
  const sources: Source[] = [];
  each(tree, (node) => {
    const found = dialect.source(node);
    if (found) sources.push(found);
  });
  const times = (table: string) => sources.filter((source) => source.table === table).length;
  const tables = new Map<string, Set<string>>();
  for (const { alias, table } of sources) {
    tables.set(alias, (tables.get(alias) ?? new Set()).add(table));
  }
  each(tree, (node) => {
    const column = dialect.column(node);
    if (!column || column.parts.length < 2) return;
    const last = column.parts.at(-1);
    if (sources.length === 1) return column.set([last]);
    const [table, ...others] = tables.get(dialect.text(column.parts.at(-2)) ?? '') ?? [];
    if (table && others.length === 0 && times(table) === 1) {
      column.set([dialect.part(table), last]);
    }
  });
  for (const source of sources) {
    if (sources.length === 1 || times(source.table) === 1) source.unalias();
  }
}

/** `undefined` when the statement cannot be read, and so cannot be compared. */
export async function sqlShape(
  sql: string,
  { dialect, parser }: Pick<GuardOptions, 'dialect' | 'parser'>,
): Promise<string | undefined> {
  try {
    if (dialect === 'postgres') {
      const tree = clean(await parse(sql)) as { stmts: { stmt: Node }[] };
      const select = tree.stmts[0]?.stmt.SelectStmt as Node | undefined;
      for (const target of (select?.targetList ?? []) as { ResTarget: Node }[]) {
        delete target.ResTarget.name;
      }
      plainNames(tree, postgres);
      return JSON.stringify(tree.stmts);
    }
    if (!parser) return undefined;
    const tree = clean(await parseTsql(sql, parser)) as { Batches: { Statements: Node[] }[] };
    const query = tree.Batches[0]?.Statements[0]?.QueryExpression as Node | undefined;
    for (const element of (query?.SelectElements ?? []) as Node[]) delete element.ColumnName;
    plainNames(tree, tsql);
    return JSON.stringify(tree.Batches);
  } catch {
    return undefined;
  }
}
