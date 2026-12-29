/**
 * Name resolution shared by both dialects: which tables, derived tables and columns a name can
 * mean at one point of a query. Identifiers arrive as the parser folded them; `fold` adds the
 * comparison rule of the dialect.
 *
 * A column is only reported as known when the name is certain. Anything doubtful stays unknown,
 * so it is refused.
 */
import { Refusal } from './messages.ts';
import type { Table, TableName } from './types.ts';

export type Fold = (identifier: string) => string;

/** Output columns in order. `null` is a column that no name can reach. */
export type Columns = readonly (string | null)[];

export interface Relation {
  /** The name that qualifies its columns. */
  name: string;
  /** Set for a base table used without an alias, which `schema.table.column` can also reach. */
  table?: TableName;
  columns: Columns;
}

/** One entry of a FROM clause: the relations it makes visible and the columns `*` expands to. */
export interface FromItem {
  relations: Relation[];
  columns: Columns;
}

/** The FROM items visible at one query level, linked to the levels around it. */
export interface Level {
  parent: Level | null;
  items: readonly FromItem[];
}

/** WITH queries in scope. `pending` is declared but not yet readable, and hides outer names. */
export type Ctes = ReadonlyMap<string, Columns | 'pending'>;

/** Column aliases rename from the left. The names they leave untouched are not trusted. */
export function renamed(columns: Columns, aliases: readonly string[]): Columns {
  if (aliases.length === 0) return columns;
  const length = Math.max(columns.length, aliases.length);
  return Array.from({ length }, (_, index) => aliases[index] ?? null);
}

/** A derived table, WITH query or function in FROM, known by one name. */
export function derivedItem(
  name: string | undefined,
  columns: Columns,
  aliases: readonly string[] = [],
): FromItem {
  const output = renamed(columns, aliases);
  return {
    relations: name === undefined ? [] : [{ name, columns: output }],
    columns: output,
  };
}

export class Names {
  constructor(
    private readonly tables: readonly Table[],
    private readonly fold: Fold,
  ) {}

  private same(a: string | null, b: string): boolean {
    return a !== null && this.fold(a) === this.fold(b);
  }

  private has(columns: Columns, name: string): boolean {
    return columns.some((column) => this.same(column, name));
  }

  /** A FROM reference that is not schema-qualified can only be a WITH query in scope. */
  cte(ctes: Ctes, name: string): Columns {
    const columns = ctes.get(this.fold(name));
    if (columns === undefined || columns === 'pending') {
      throw new Refusal('unqualified_table', name);
    }
    return columns;
  }

  withCte(ctes: Ctes, name: string, columns: Columns | 'pending'): Ctes {
    return new Map(ctes).set(this.fold(name), columns);
  }

  table(schema: string, name: string): Table {
    const found = this.tables.find((t) => this.same(t.schema, schema) && this.same(t.name, name));
    if (!found) throw new Refusal('table_not_allowed', `${schema}.${name}`);
    return found;
  }

  joinedColumns(left: Columns, right: Columns, using: readonly string[]): Columns {
    const rest = (columns: Columns) =>
      columns.filter((column) => !using.some((name) => this.same(column, name)));
    return [...using, ...rest(left), ...rest(right)];
  }

  /** The columns both sides share, which NATURAL JOIN merges. */
  common(left: Columns, right: Columns): string[] {
    return left.filter((column): column is string => column !== null && this.has(right, column));
  }

  /** The relations a qualifier names, taken from the innermost level that has any. */
  private relations(level: Level | null, qualifier: readonly string[]): Relation[] {
    const [first = '', second] = qualifier;
    for (let current = level; current; current = current.parent) {
      const found = current.items
        .flatMap((item) => item.relations)
        .filter((relation) =>
          second === undefined
            ? this.same(relation.name, first)
            : relation.table !== undefined &&
              this.same(relation.table.schema, first) &&
              this.same(relation.table.name, second),
        );
      if (found.length > 0) return found;
    }
    return [];
  }

  /** Columns that `*`, `alias.*` or `schema.table.*` expands to. */
  star(level: Level, qualifier: readonly string[]): Columns {
    if (qualifier.length === 0) return level.items.flatMap((item) => item.columns);
    const [relation, ...others] = this.relations(level, qualifier);
    if (!relation || others.length > 0) {
      throw new Refusal('unknown_column', [...qualifier, '*'].join('.'));
    }
    return relation.columns;
  }

  /** Refuses a column reference that could mean anything but a column or a whole row. */
  column(level: Level, parts: readonly string[]): void {
    const written = parts.join('.');
    if (parts.length > 3) throw new Refusal('cross_database', written);
    const name = parts.at(-1) ?? '';

    if (parts.length === 1) {
      for (let current: Level | null = level; current; current = current.parent) {
        if (current.items.some((item) => this.has(item.columns, name))) return;
        if (current.items.some((item) => item.relations.some((r) => this.has(r.columns, name)))) {
          return;
        }
      }
      if (this.relations(level, parts).length > 0) return; // whole row
      throw new Refusal('unknown_column', written);
    }

    // PostgreSQL reads `alias.name` as a function call when the alias has no such column.
    const relations = this.relations(level, parts.slice(0, -1));
    if (relations.length === 0 || !relations.every((r) => this.has(r.columns, name))) {
      throw new Refusal('unknown_column', written);
    }
  }
}
