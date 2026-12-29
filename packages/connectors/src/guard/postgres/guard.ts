/**
 * Walks PostgreSQL's own parse tree. Every node kind and every field is listed here; one that is
 * not listed refuses the statement, so nothing is ever skipped unchecked.
 */
import { parse } from 'libpg-query';
import { Refusal } from '../messages.ts';
import {
  type Columns,
  type Ctes,
  derivedItem,
  type FromItem,
  type Level,
  Names,
  renamed,
} from '../scope.ts';
import type { Table, TableName } from '../types.ts';
import { FUNCTIONS, OPERATORS, ROW_SOURCES, TYPES, VALUE_FUNCTIONS } from './allow.ts';

type Fields = Record<string, unknown>;

/** PostgreSQL's own limit on output columns. Without it, nested `*, *` doubles at every level. */
const MAX_COLUMNS = 1664;

function capped<T extends Columns>(columns: T): T {
  if (columns.length > MAX_COLUMNS) throw new Refusal('too_long');
  return columns;
}

/** Where an expression stands: what it can name. */
interface Context {
  level: Level;
  ctes: Ctes;
}

function fields(value: unknown, what: string, known: string): Fields {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Refusal('unsupported', what);
  }
  const names = new Set(known.split(' '));
  for (const key of Object.keys(value)) {
    if (!names.has(key)) throw new Refusal('unsupported', `${what}.${key}`);
  }
  return value as Fields;
}

/** A node is an object with one key: its kind. */
function unwrap(node: unknown): [string, unknown] {
  const [entry, ...others] = Object.entries((node ?? {}) as Fields);
  if (!entry || others.length > 0) throw new Refusal('unsupported', 'this statement', 'statement');
  return entry;
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function text(node: unknown): string {
  const [kind, body] = unwrap(node);
  if (kind !== 'String') throw new Refusal('unsupported', kind);
  return (fields(body, kind, 'sval').sval as string | undefined) ?? '';
}

const texts = (value: unknown): string[] => list(value).map(text);

/** The name without `pg_catalog.`, or nothing when it points to another schema. */
function builtin(names: readonly string[]): string | undefined {
  if (names.length === 1) return names[0];
  if (names.length === 2 && names[0] === 'pg_catalog') return names[1];
  return undefined;
}

function operator(name: unknown): void {
  const names = texts(name);
  const found = builtin(names);
  if (found === undefined || !OPERATORS.has(found)) {
    throw new Refusal('operator_not_allowed', names.join('.'));
  }
}

function aliasOf(value: unknown): { name?: string; columns: string[] } {
  if (value === undefined) return { columns: [] };
  const alias = fields(value, 'Alias', 'aliasname colnames');
  return { name: alias.aliasname as string, columns: texts(alias.colnames) };
}

class Walker {
  /** Allowed tables the statement reads, by `schema.name`. */
  readonly read = new Map<string, TableName>();

  constructor(private readonly names: Names) {}

  /** Checks one SELECT at any depth and returns its output columns. */
  select(node: unknown, parent: Level | null, outer: Ctes): Columns {
    const select = fields(
      node,
      'SelectStmt',
      'distinctClause intoClause targetList fromClause whereClause groupClause groupDistinct ' +
        'havingClause windowClause valuesLists sortClause limitOffset limitCount limitOption ' +
        'lockingClause withClause op all larg rarg',
    );
    if (select.intoClause) throw new Refusal('into');
    if (select.lockingClause) throw new Refusal('locking');

    const ctes = this.with(select.withClause, parent, outer);
    const outside: Context = { level: { parent, items: [] }, ctes };
    this.optional(select.limitOffset, outside);
    this.optional(select.limitCount, outside);

    if (select.op !== 'SETOP_NONE') {
      const columns = this.select(select.larg, parent, ctes);
      this.select(select.rarg, parent, ctes);
      // ORDER BY over a set operation can only name its output columns.
      const result: Context = {
        level: { parent: null, items: [derivedItem(undefined, columns)] },
        ctes,
      };
      for (const sort of list(select.sortClause)) this.sort(sort, result, []);
      return columns;
    }

    const items: FromItem[] = [];
    for (const from of list(select.fromClause)) items.push(this.from(from, items, parent, ctes));
    const context: Context = { level: { parent, items }, ctes };

    const rows = list(select.valuesLists).map((row) => {
      const [kind, body] = unwrap(row);
      if (kind !== 'List') throw new Refusal('unsupported', kind);
      const values = list(fields(body, kind, 'items').items);
      for (const value of values) this.expression(value, context);
      return values.length;
    });
    if (rows.length > 0) {
      const columns = Array.from({ length: rows[0] ?? 0 }, (_, i) => `column${i + 1}`);
      const result: Context = { level: { parent, items: [derivedItem(undefined, columns)] }, ctes };
      for (const sort of list(select.sortClause)) this.sort(sort, result, []);
      return columns;
    }

    const output: (string | null)[] = [];
    for (const target of list(select.targetList)) {
      for (const column of capped(this.target(target, context))) output.push(column);
      capped(output);
    }

    this.optional(select.whereClause, context);
    this.optional(select.havingClause, context);
    for (const group of list(select.groupClause)) this.grouping(group, context, output);
    for (const window of list(select.windowClause)) {
      const [kind, body] = unwrap(window);
      if (kind !== 'WindowDef') throw new Refusal('unsupported', kind);
      this.window(body, context);
    }
    for (const distinct of list(select.distinctClause)) {
      // Plain DISTINCT is one empty node; DISTINCT ON lists expressions.
      if (Object.keys(distinct as Fields).length > 0) this.byOutput(distinct, context, output);
    }
    for (const sort of list(select.sortClause)) this.sort(sort, context, output);
    return output;
  }

  private with(node: unknown, parent: Level | null, outer: Ctes): Ctes {
    if (node === undefined) return outer;
    const clause = fields(node, 'WithClause', 'ctes recursive location');
    const queries = list(clause.ctes).map((entry) => {
      const [kind, body] = unwrap(entry);
      if (kind !== 'CommonTableExpr') throw new Refusal('unsupported', kind);
      return fields(
        body,
        kind,
        'ctename aliascolnames ctematerialized ctequery location cterecursive cterefcount',
      );
    });

    let ctes = outer;
    // In WITH RECURSIVE a later name already hides an outer one, so it must not resolve outside.
    if (clause.recursive) {
      for (const query of queries) {
        ctes = this.names.withCte(ctes, query.ctename as string, 'pending');
      }
    }

    for (const query of queries) {
      const name = query.ctename as string;
      const aliases = texts(query.aliascolnames);
      const [kind, body] = unwrap(query.ctequery);
      if (kind !== 'SelectStmt') throw new Refusal('data_changing_cte');

      const columns = clause.recursive
        ? this.recursive(body, parent, ctes, name, aliases)
        : this.select(body, parent, ctes);
      ctes = this.names.withCte(ctes, name, renamed(columns, aliases));
    }
    return ctes;
  }

  /**
   * A query in WITH RECURSIVE. The first term of its UNION fixes the columns the second term
   * reads from itself. Each term is walked once, however deeply the queries nest.
   */
  private recursive(
    node: unknown,
    parent: Level | null,
    ctes: Ctes,
    name: string,
    aliases: readonly string[],
  ): Columns {
    const union = node as Fields;
    const plain = Object.keys(union).every((key) =>
      ['op', 'all', 'larg', 'rarg', 'limitOption'].includes(key),
    );
    // Anything else cannot refer to itself, and stays hidden from itself while it is checked.
    if (union.op !== 'SETOP_UNION' || !plain) return this.select(node, parent, ctes);

    const columns = this.select(union.larg, parent, ctes);
    this.select(union.rarg, parent, this.names.withCte(ctes, name, renamed(columns, aliases)));
    return columns;
  }

  /** One FROM entry. `before` holds the entries to its left, which LATERAL may read. */
  private from(
    node: unknown,
    before: readonly FromItem[],
    parent: Level | null,
    ctes: Ctes,
  ): FromItem {
    const [kind, body] = unwrap(node);
    const lateral: Level = { parent, items: before };

    if (kind === 'RangeVar') return this.table(body, ctes);

    if (kind === 'RangeSubselect') {
      const sub = fields(body, kind, 'lateral subquery alias');
      const [queryKind, query] = unwrap(sub.subquery);
      if (queryKind !== 'SelectStmt') throw new Refusal('unsupported', queryKind);
      const alias = aliasOf(sub.alias);
      const columns = this.select(query, sub.lateral ? lateral : parent, ctes);
      return derivedItem(alias.name, columns, alias.columns);
    }

    if (kind === 'RangeFunction') return this.rowSource(body, { level: lateral, ctes });

    if (kind === 'JoinExpr') {
      const join = fields(
        body,
        kind,
        'jointype isNatural larg rarg usingClause join_using_alias quals alias rtindex',
      );
      const left = this.from(join.larg, before, parent, ctes);
      const right = this.from(join.rarg, [...before, left], parent, ctes);
      const using = join.isNatural
        ? this.names.common(left.columns, right.columns)
        : texts(join.usingClause);
      for (const name of using) {
        this.names.column({ parent: null, items: [left] }, [name]);
        this.names.column({ parent: null, items: [right] }, [name]);
      }
      this.optional(join.quals, { level: { parent, items: [left, right] }, ctes });

      const columns = capped(this.names.joinedColumns(left.columns, right.columns, using));
      const alias = aliasOf(join.alias);
      // A join alias hides the names inside the join.
      if (alias.name !== undefined) return derivedItem(alias.name, columns, alias.columns);
      const usingAlias = aliasOf(join.join_using_alias);
      return {
        relations: [
          ...left.relations,
          ...right.relations,
          ...(usingAlias.name === undefined ? [] : [{ name: usingAlias.name, columns: using }]),
        ],
        columns,
      };
    }

    throw new Refusal('unsupported', kind);
  }

  private table(node: unknown, ctes: Ctes): FromItem {
    const range = fields(
      node,
      'RangeVar',
      'catalogname schemaname relname inh relpersistence alias location',
    );
    const schema = range.schemaname as string | undefined;
    const name = range.relname as string;
    if (range.catalogname) {
      throw new Refusal('cross_database', `${range.catalogname}.${schema}.${name}`);
    }
    const alias = aliasOf(range.alias);
    if (schema === undefined) {
      return derivedItem(alias.name ?? name, this.names.cte(ctes, name), alias.columns);
    }
    if (schema === 'information_schema' || schema.startsWith('pg_')) {
      throw new Refusal('system_catalog', `${schema}.${name}`);
    }
    const table = this.names.table(schema, name);
    this.read.set(JSON.stringify([table.schema, table.name]), {
      schema: table.schema,
      name: table.name,
    });
    if (alias.name !== undefined) return derivedItem(alias.name, table.columns, alias.columns);
    return { relations: [{ name, table, columns: table.columns }], columns: table.columns };
  }

  private rowSource(node: unknown, context: Context): FromItem {
    const range = fields(node, 'RangeFunction', 'lateral ordinality functions alias coldeflist');
    const [entry, ...others] = list(range.functions);
    if (others.length > 0)
      throw new Refusal('unsupported', 'several functions in one FROM entry', 'several_functions');
    const [listKind, listBody] = unwrap(entry);
    if (listKind !== 'List') throw new Refusal('unsupported', listKind);
    const [call, definitions] = list(fields(listBody, listKind, 'items').items);
    const [kind, body] = unwrap(call);
    if (kind !== 'FuncCall') throw new Refusal('unsupported', kind);
    const written = texts((body as Fields).funcname);
    const name = builtin(written) ?? '';
    const fixed = ROW_SOURCES.get(name);
    if (!fixed) throw new Refusal('function_not_allowed', written.join('.'));
    this.call(body, context, true);
    if (range.coldeflist || (definitions && Object.keys(definitions as Fields).length > 0)) {
      throw new Refusal('unsupported', 'a column definition list', 'column_definitions');
    }

    const alias = aliasOf(range.alias);
    // `unnest` of several arrays has one column per array, none of them named after the alias.
    const arrays = name === 'unnest' ? list((body as Fields).args).length : 1;
    const columns: (string | null)[] =
      arrays > 1
        ? Array.from({ length: arrays }, () => null)
        : fixed.length > 0
          ? [...fixed]
          : [alias.name ?? name];
    if (range.ordinality) columns.push('ordinality');
    return derivedItem(alias.name ?? name, columns, alias.columns);
  }

  /** A select-list entry, and the output column names that are certain for it. */
  private target(node: unknown, context: Context): Columns {
    const [kind, body] = unwrap(node);
    if (kind !== 'ResTarget') throw new Refusal('unsupported', kind);
    const target = fields(body, kind, 'name val location');
    const [valueKind, value] = unwrap(target.val);

    if (valueKind === 'ColumnRef') {
      const parts = list(fields(value, valueKind, 'fields location').fields);
      if (unwrap(parts.at(-1))[0] === 'A_Star') {
        return this.names.star(context.level, texts(parts.slice(0, -1)));
      }
    }
    this.expression(target.val, context);
    return [(target.name as string | undefined) ?? this.impliedName(target.val)];
  }

  private impliedName(node: unknown): string | null {
    const [kind, body] = unwrap(node);
    const value = body as Fields;
    if (kind === 'ColumnRef') return text(list(value.fields).at(-1));
    if (kind === 'FuncCall') return text(list(value.funcname).at(-1));
    if (kind === 'CoalesceExpr') return 'coalesce';
    if (kind === 'TypeCast' && unwrap(value.arg)[0] === 'ColumnRef') {
      return this.impliedName(value.arg);
    }
    return null;
  }

  /** GROUP BY, ORDER BY and DISTINCT ON may name an output column, but only on its own. */
  private byOutput(node: unknown, context: Context, output: Columns): void {
    const [kind, body] = unwrap(node);
    if (kind === 'ColumnRef') {
      const parts = list((body as Fields).fields);
      const [only] = parts;
      if (parts.length === 1 && unwrap(only)[0] === 'String' && output.includes(text(only))) return;
    }
    this.expression(node, context);
  }

  private grouping(node: unknown, context: Context, output: Columns): void {
    const [kind, body] = unwrap(node);
    if (kind === 'GroupingSet') {
      const set = fields(body, kind, 'kind content location');
      for (const entry of list(set.content)) this.grouping(entry, context, output);
    } else if (kind === 'RowExpr') {
      const row = fields(body, kind, 'args row_format location');
      for (const entry of list(row.args)) this.grouping(entry, context, output);
    } else {
      this.byOutput(node, context, output);
    }
  }

  private sort(node: unknown, context: Context, output: Columns): void {
    const [kind, body] = unwrap(node);
    if (kind !== 'SortBy') throw new Refusal('unsupported', kind);
    const sort = fields(body, kind, 'node sortby_dir sortby_nulls useOp location');
    if (sort.useOp) operator(sort.useOp);
    this.byOutput(sort.node, context, output);
  }

  private window(node: unknown, context: Context): void {
    const window = fields(
      node,
      'WindowDef',
      'name refname partitionClause orderClause frameOptions startOffset endOffset location',
    );
    for (const entry of list(window.partitionClause)) this.expression(entry, context);
    for (const sort of list(window.orderClause)) this.sort(sort, context, []);
    this.optional(window.startOffset, context);
    this.optional(window.endOffset, context);
  }

  private call(node: unknown, context: Context, inFrom = false): void {
    const call = fields(
      node,
      'FuncCall',
      'funcname args agg_order agg_filter over agg_within_group agg_star agg_distinct ' +
        'func_variadic funcformat location',
    );
    const written = texts(call.funcname);
    const name = builtin(written);
    if (name === undefined || !FUNCTIONS.has(name)) {
      throw new Refusal('function_not_allowed', written.join('.'));
    }
    // A series is a row source; anywhere else it multiplies rows out of sight.
    if (name === 'generate_series' && !inFrom) {
      throw new Refusal('unsupported', 'generate_series outside FROM', 'generate_series_place');
    }
    for (const argument of list(call.args)) this.expression(argument, context);
    for (const sort of list(call.agg_order)) this.sort(sort, context, []);
    this.optional(call.agg_filter, context);
    if (call.over) this.window(call.over, context);
  }

  private type(node: unknown): void {
    const type = fields(node, 'TypeName', 'names typmods typemod arrayBounds location');
    const written = texts(type.names);
    const name = builtin(written);
    if (name === undefined || !TYPES.has(name)) {
      throw new Refusal('type_not_allowed', written.join('.'));
    }
    for (const modifier of list(type.typmods)) {
      if (unwrap(modifier)[0] !== 'A_Const') throw new Refusal('type_not_allowed', name);
    }
  }

  private optional(node: unknown, context: Context): void {
    if (node !== undefined) this.expression(node, context);
  }

  private expression(node: unknown, context: Context): void {
    const [kind, body] = unwrap(node);
    const read = (known: string) => fields(body, kind, known);
    const each = (value: unknown) => {
      for (const entry of list(value)) this.expression(entry, context);
    };

    switch (kind) {
      case 'A_Const':
        read('ival fval boolval sval bsval isnull location');
        return;
      case 'ColumnRef': {
        const parts = list(read('fields location').fields);
        const star = unwrap(parts.at(-1))[0] === 'A_Star';
        if (star) this.names.star(context.level, texts(parts.slice(0, -1)));
        else this.names.column(context.level, texts(parts));
        return;
      }
      case 'A_Expr': {
        const expr = read('kind name lexpr rexpr rexpr_list_start rexpr_list_end location');
        // BETWEEN carries its keyword where the others carry an operator.
        if (!String(expr.kind).includes('BETWEEN')) operator(expr.name);
        this.optional(expr.lexpr, context);
        this.optional(expr.rexpr, context);
        return;
      }
      case 'List':
        each(read('items').items);
        return;
      case 'BoolExpr':
        each(read('boolop args location').args);
        return;
      case 'NullTest':
        this.expression(read('arg nulltesttype argisrow location').arg, context);
        return;
      case 'BooleanTest':
        this.expression(read('arg booltesttype location').arg, context);
        return;
      case 'CaseExpr': {
        const expr = read('arg args defresult location');
        this.optional(expr.arg, context);
        each(expr.args);
        this.optional(expr.defresult, context);
        return;
      }
      case 'CaseWhen': {
        const when = read('expr result location');
        this.expression(when.expr, context);
        this.expression(when.result, context);
        return;
      }
      case 'CoalesceExpr':
        each(read('args location').args);
        return;
      case 'MinMaxExpr':
        each(read('op args location').args);
        return;
      case 'RowExpr':
        each(read('args row_format location').args);
        return;
      case 'A_ArrayExpr':
        each(read('elements list_start list_end location').elements);
        return;
      case 'GroupingFunc':
        each(read('args location').args);
        return;
      case 'CollateClause': {
        const collate = read('arg collname location');
        const written = texts(collate.collname);
        if (builtin(written) === undefined) throw new Refusal('unsupported', written.join('.'));
        this.expression(collate.arg, context);
        return;
      }
      case 'NamedArgExpr':
        this.expression(read('arg name argnumber location').arg, context);
        return;
      case 'FuncCall':
        this.call(body, context);
        return;
      case 'TypeCast': {
        const cast = read('arg typeName location');
        this.type(cast.typeName);
        this.expression(cast.arg, context);
        return;
      }
      case 'SQLValueFunction': {
        const op = String(read('op typmod location').op);
        if (!VALUE_FUNCTIONS.has(op)) {
          throw new Refusal('session_function', op.replace(/^SVFOP_|_N$/g, '').toLowerCase());
        }
        return;
      }
      case 'A_Indirection': {
        const indirection = read('arg indirection');
        // Subscripts only: `(o).name` calls the function `name` when there is no such column.
        for (const step of list(indirection.indirection)) {
          const [stepKind, index] = unwrap(step);
          if (stepKind !== 'A_Indices') throw new Refusal('field_selection');
          const bounds = fields(index, stepKind, 'is_slice lidx uidx');
          this.optional(bounds.lidx, context);
          this.optional(bounds.uidx, context);
        }
        this.expression(indirection.arg, context);
        return;
      }
      case 'SubLink': {
        const link = read('subLinkType testexpr operName subselect location');
        this.optional(link.testexpr, context);
        if (link.operName) operator(link.operName);
        const [queryKind, query] = unwrap(link.subselect);
        if (queryKind !== 'SelectStmt') throw new Refusal('unsupported', queryKind);
        this.select(query, context.level, context.ctes);
        return;
      }
      default:
        throw new Refusal('unsupported', kind);
    }
  }
}

export async function guardPostgres(sql: string, tables: readonly Table[]): Promise<TableName[]> {
  const tree = await parse(sql).catch((error: unknown) => {
    throw new Refusal('syntax', error instanceof Error ? error.message : 'parse error');
  });
  const [statement, ...others] = tree.stmts ?? [];
  if (!statement) throw new Refusal('syntax', 'there is no statement', 'no_statement');
  if (others.length > 0) throw new Refusal('multiple_statements');
  const [kind, body] = unwrap(statement.stmt);
  if (kind !== 'SelectStmt') throw new Refusal('not_select');

  // The parser already folded unquoted identifiers, so names compare exactly.
  const walker = new Walker(new Names(tables, (identifier) => identifier));
  walker.select(body, null, new Map());
  return [...walker.read.values()];
}
