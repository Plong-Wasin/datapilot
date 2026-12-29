/**
 * Walks ScriptDom's own parse tree. Every node type and every field is listed here; one that is
 * not listed refuses the statement, so nothing is ever skipped unchecked.
 */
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
import type { ParserService, Table, TableName } from '../types.ts';
import {
  BINARY_OPERATORS,
  COMPARISONS,
  DATE_PART_FUNCTIONS,
  DATE_PARTS,
  FUNCTIONS,
  SESSION_FUNCTIONS,
  TYPES,
  UNARY_OPERATORS,
} from './allow.ts';
import { parseTsql } from './client.ts';

/**
 * The connector runs these before the checked text, so that SQL Server reads it as the parser
 * did. The parser is SQL Server 2022's (`TSql160Parser`) with quoted identifiers on.
 */
export const TSQL_SESSION_SETTINGS = 'SET QUOTED_IDENTIFIER ON; SET ANSI_NULLS ON;';

/** SQL Server's own limit on output columns. Without it, nested `*, *` doubles at every level. */
const MAX_COLUMNS = 4096;

type Node = Record<string, unknown> & { $type: string };

/** Where an expression stands: what it can name. */
interface Context {
  level: Level;
  ctes: Ctes;
}

function capped<T extends Columns>(columns: T): T {
  if (columns.length > MAX_COLUMNS) throw new Refusal('too_long');
  return columns;
}

function node(value: unknown): Node {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Refusal('unsupported', 'this statement', 'statement');
  }
  const type = (value as Node).$type;
  if (typeof type !== 'string') throw new Refusal('unsupported', 'this statement', 'statement');
  return value as Node;
}

/** Refuses a node that holds any field not named in `known`. */
function fields(value: Node, known: string): Node {
  const names = new Set(known.split(' '));
  for (const key of Object.keys(value)) {
    if (key !== '$type' && !names.has(key)) {
      throw new Refusal('unsupported', `${value.$type}.${key}`);
    }
  }
  return value;
}

function typed(value: unknown, type: string, known: string): Node {
  const found = node(value);
  if (found.$type !== type) throw new Refusal('unsupported', found.$type);
  return fields(found, known);
}

function list(value: unknown): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Refusal('unsupported', 'this statement', 'statement');
  return value;
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new Refusal('unsupported', 'this statement', 'statement');
  return value;
}

const identifier = (value: unknown): string =>
  text(typed(value, 'Identifier', 'Value QuoteType').Value);

const identifiers = (value: unknown): string[] => list(value).map(identifier);

function multiPart(value: unknown): string[] {
  const name = typed(value, 'MultiPartIdentifier', 'Count Identifiers');
  return identifiers(name.Identifiers);
}

const collation = (value: Node): void => {
  if (value.Collation !== undefined) identifier(value.Collation);
};

const isColumn = (value: Node): boolean =>
  value.$type === 'ColumnReferenceExpression' && value.ColumnType === 'Regular';

class Walker {
  /** Allowed tables the statement reads, by `schema.name`. */
  readonly read = new Map<string, TableName>();

  constructor(private readonly names: Names) {}

  statement(value: Node): void {
    if (value.$type !== 'SelectStatement') {
      if (value.$type.endsWith('Statement')) throw new Refusal('not_select');
      throw new Refusal('unsupported', value.$type);
    }
    if (value.Into !== undefined) throw new Refusal('into');
    if (value.OptimizerHints !== undefined) throw new Refusal('unsupported', 'OPTION');
    const select = fields(value, 'QueryExpression WithCtesAndXmlNamespaces');
    const ctes = this.with(select.WithCtesAndXmlNamespaces);
    this.query(select.QueryExpression, null, ctes);
  }

  private with(value: unknown): Ctes {
    let ctes: Ctes = new Map();
    if (value === undefined) return ctes;
    const clause = typed(value, 'WithCtesAndXmlNamespaces', 'CommonTableExpressions');
    for (const entry of list(clause.CommonTableExpressions)) {
      const cte = typed(entry, 'CommonTableExpression', 'ExpressionName Columns QueryExpression');
      const name = identifier(cte.ExpressionName);
      const aliases = identifiers(cte.Columns);
      // Inside its own body the name means itself, known only after the first term of a UNION.
      let inside = this.names.withCte(ctes, name, 'pending');
      const [anchor, ...others] = this.unionTerms(node(cte.QueryExpression));
      const columns = this.query(anchor, null, inside);
      inside = this.names.withCte(ctes, name, renamed(columns, aliases));
      for (const term of others) this.query(term, null, inside);
      ctes = inside;
    }
    return ctes;
  }

  private unionTerms(query: Node): Node[] {
    const terms: Node[] = [];
    let current = query;
    while (
      current.$type === 'BinaryQueryExpression' &&
      current.BinaryQueryExpressionType === 'Union'
    ) {
      fields(current, 'BinaryQueryExpressionType All FirstQueryExpression SecondQueryExpression');
      terms.push(node(current.SecondQueryExpression));
      current = node(current.FirstQueryExpression);
    }
    terms.push(current);
    return terms.reverse();
  }

  /** Checks one query at any depth and returns its output columns. */
  private query(value: unknown, parent: Level | null, ctes: Ctes): Columns {
    const query = node(value);
    const tail = 'OrderByClause OffsetClause ForClause';
    if (query.ForClause !== undefined) {
      if (node(query.ForClause).$type === 'UpdateForClause') throw new Refusal('locking');
      throw new Refusal('unsupported', 'FOR XML or FOR JSON', 'for_xml_json');
    }

    if (query.$type === 'QuerySpecification') {
      fields(
        query,
        `UniqueRowFilter SelectElements TopRowFilter FromClause WhereClause GroupByClause ` +
          `HavingClause WindowClause ${tail}`,
      );
      return this.specification(query, parent, ctes);
    }

    let columns: Columns;
    if (query.$type === 'BinaryQueryExpression') {
      fields(
        query,
        `BinaryQueryExpressionType All FirstQueryExpression SecondQueryExpression ${tail}`,
      );
      columns = this.query(query.FirstQueryExpression, parent, ctes);
      this.query(query.SecondQueryExpression, parent, ctes);
    } else if (query.$type === 'QueryParenthesisExpression') {
      fields(query, `QueryExpression ${tail}`);
      columns = this.query(query.QueryExpression, parent, ctes);
    } else {
      throw new Refusal('unsupported', query.$type);
    }
    // ORDER BY over a set operation can only name its output columns.
    const result: Context = {
      level: { parent: null, items: [derivedItem(undefined, columns)] },
      ctes,
    };
    this.order(query.OrderByClause, result, []);
    this.offset(query.OffsetClause, { level: { parent, items: [] }, ctes });
    return columns;
  }

  private specification(select: Node, parent: Level | null, ctes: Ctes): Columns {
    const outside: Context = { level: { parent, items: [] }, ctes };
    if (select.TopRowFilter !== undefined) {
      const top = typed(select.TopRowFilter, 'TopRowFilter', 'Expression Percent WithTies');
      this.expression(top.Expression, outside);
    }
    this.offset(select.OffsetClause, outside);

    const items: FromItem[] = [];
    if (select.FromClause !== undefined) {
      const from = typed(select.FromClause, 'FromClause', 'TableReferences');
      for (const entry of list(from.TableReferences)) items.push(this.from(entry, parent, ctes));
    }
    const context: Context = { level: { parent, items }, ctes };

    const output: (string | null)[] = [];
    for (const element of list(select.SelectElements)) {
      for (const column of capped(this.element(element, context))) output.push(column);
      capped(output);
    }

    this.where(select.WhereClause, 'WhereClause', context);
    this.where(select.HavingClause, 'HavingClause', context);
    if (select.GroupByClause !== undefined) {
      const group = typed(
        select.GroupByClause,
        'GroupByClause',
        'GroupByOption GroupingSpecifications',
      );
      for (const entry of list(group.GroupingSpecifications)) this.grouping(entry, context);
    }
    if (select.WindowClause !== undefined) {
      const clause = typed(select.WindowClause, 'WindowClause', 'WindowDefinition');
      for (const entry of list(clause.WindowDefinition)) {
        const window = typed(
          entry,
          'WindowDefinition',
          'WindowName RefWindowName Partitions OrderByClause WindowFrameClause',
        );
        this.window(window, context);
      }
    }
    this.order(select.OrderByClause, context, output);
    return output;
  }

  private where(value: unknown, type: string, context: Context): void {
    if (value === undefined) return;
    this.expression(typed(value, type, 'SearchCondition').SearchCondition, context);
  }

  private offset(value: unknown, context: Context): void {
    if (value === undefined) return;
    const clause = typed(value, 'OffsetClause', 'OffsetExpression FetchExpression');
    this.expression(clause.OffsetExpression, context);
    this.optional(clause.FetchExpression, context);
  }

  private grouping(value: unknown, context: Context): void {
    const group = node(value);
    const each = (entries: unknown) => {
      for (const entry of list(entries)) this.grouping(entry, context);
    };
    switch (group.$type) {
      case 'ExpressionGroupingSpecification':
        this.expression(fields(group, 'Expression').Expression, context);
        return;
      case 'RollupGroupingSpecification':
      case 'CubeGroupingSpecification':
        each(fields(group, 'Arguments').Arguments);
        return;
      case 'GroupingSetsGroupingSpecification':
        each(fields(group, 'Sets').Sets);
        return;
      case 'CompositeGroupingSpecification':
        each(fields(group, 'Items').Items);
        return;
      case 'GrandTotalGroupingSpecification':
        fields(group, '');
        return;
      default:
        throw new Refusal('unsupported', group.$type);
    }
  }

  /** ORDER BY may name an output column, but only on its own. */
  private order(value: unknown, context: Context, output: Columns): void {
    if (value === undefined) return;
    const clause = typed(value, 'OrderByClause', 'OrderByElements AllSortOrder');
    if (clause.AllSortOrder !== 'NotSpecified') throw new Refusal('unsupported', 'ORDER BY ALL');
    for (const entry of list(clause.OrderByElements)) {
      const element = typed(entry, 'ExpressionWithSortOrder', 'Expression SortOrder');
      const expression = node(element.Expression);
      if (isColumn(expression) && expression.Collation === undefined) {
        const parts = multiPart(expression.MultiPartIdentifier);
        const [only] = parts;
        if (parts.length === 1 && only !== undefined && output.includes(only)) {
          fields(expression, 'ColumnType MultiPartIdentifier');
          continue;
        }
      }
      this.expression(expression, context);
    }
  }

  /** The body of OVER, or a named window. The caller has checked its field names. */
  private window(window: Node, context: Context): void {
    if (window.WindowName !== undefined) identifier(window.WindowName);
    if (window.RefWindowName !== undefined) identifier(window.RefWindowName);
    for (const entry of list(window.Partitions)) this.expression(entry, context);
    this.order(window.OrderByClause, context, []);
    if (window.WindowFrameClause === undefined) return;
    const frame = typed(
      window.WindowFrameClause,
      'WindowFrameClause',
      'Top Bottom WindowFrameType',
    );
    for (const bound of [frame.Top, frame.Bottom]) {
      if (bound === undefined) continue;
      const delimiter = typed(bound, 'WindowDelimiter', 'WindowDelimiterType OffsetValue');
      this.optional(delimiter.OffsetValue, context);
    }
  }

  /** A select-list entry, and the output column names that are certain for it. */
  private element(value: unknown, context: Context): Columns {
    const element = node(value);
    if (element.$type === 'SelectStarExpression') {
      const star = fields(element, 'Qualifier');
      const qualifier = star.Qualifier === undefined ? [] : multiPart(star.Qualifier);
      return this.star(context, qualifier);
    }
    if (element.$type !== 'SelectScalarExpression') {
      throw new Refusal('unsupported', element.$type);
    }
    const scalar = fields(element, 'Expression ColumnName');
    const expression = node(scalar.Expression);
    this.expression(expression, context);
    if (scalar.ColumnName !== undefined) {
      const name = typed(
        scalar.ColumnName,
        'IdentifierOrValueExpression',
        'Value Identifier ValueExpression',
      );
      if (name.Identifier !== undefined) return [identifier(name.Identifier)];
      return [text(typed(name.ValueExpression, 'StringLiteral', STRING_FIELDS).Value)];
    }
    if (!isColumn(expression)) return [null];
    return [multiPart(expression.MultiPartIdentifier).at(-1) ?? null];
  }

  private star(context: Context, qualifier: readonly string[]): Columns {
    if (qualifier.length > 2) throw new Refusal('cross_database', `${qualifier.join('.')}.*`);
    return this.names.star(context.level, qualifier);
  }

  /** One FROM entry. `outer` is what a derived table in it can name. */
  private from(value: unknown, outer: Level | null, ctes: Ctes): FromItem {
    const reference = node(value);
    switch (reference.$type) {
      case 'NamedTableReference':
        return this.table(reference, ctes);
      case 'QueryDerivedTable': {
        const derived = fields(reference, 'QueryExpression Alias Columns');
        const columns = this.query(derived.QueryExpression, outer, ctes);
        return derivedItem(identifier(derived.Alias), columns, identifiers(derived.Columns));
      }
      case 'InlineDerivedTable': {
        const derived = fields(reference, 'RowValues Alias Columns');
        const context: Context = { level: { parent: outer, items: [] }, ctes };
        for (const row of list(derived.RowValues)) {
          const values = typed(row, 'RowValue', 'ColumnValues').ColumnValues;
          for (const entry of list(values)) this.expression(entry, context);
        }
        const columns = identifiers(derived.Columns);
        return derivedItem(identifier(derived.Alias), columns);
      }
      case 'JoinParenthesisTableReference':
        return this.from(fields(reference, 'Join').Join, outer, ctes);
      case 'QualifiedJoin': {
        if (reference.JoinHint !== 'None')
          throw new Refusal('unsupported', 'a join hint', 'join_hint');
        const join = fields(
          reference,
          'QualifiedJoinType JoinHint FirstTableReference SecondTableReference SearchCondition',
        );
        const left = this.from(join.FirstTableReference, outer, ctes);
        const right = this.from(join.SecondTableReference, outer, ctes);
        this.expression(join.SearchCondition, {
          level: { parent: outer, items: [left, right] },
          ctes,
        });
        return this.joined(left, right);
      }
      case 'UnqualifiedJoin': {
        const join = fields(
          reference,
          'UnqualifiedJoinType FirstTableReference SecondTableReference',
        );
        const left = this.from(join.FirstTableReference, outer, ctes);
        // APPLY lets its right side name the left one.
        const seen =
          join.UnqualifiedJoinType === 'CrossJoin' ? outer : { parent: outer, items: [left] };
        const right = this.from(join.SecondTableReference, seen, ctes);
        return this.joined(left, right);
      }
      case 'OpenRowsetTableReference':
      case 'AdHocTableReference':
      case 'OpenQueryTableReference':
      case 'OpenXmlTableReference':
      case 'BulkOpenRowset':
      case 'InternalOpenRowset':
      case 'OpenRowsetCosmos':
        throw new Refusal('function_not_allowed', reference.$type.replace(/TableReference$/, ''));
      case 'SchemaObjectFunctionTableReference':
        throw new Refusal(
          'function_not_allowed',
          this.objectName(reference.SchemaObject).join('.'),
        );
      case 'GlobalFunctionTableReference':
        throw new Refusal('function_not_allowed', identifier(reference.Name));
      case 'PivotedTableReference':
        throw new Refusal('unsupported', 'PIVOT');
      case 'UnpivotedTableReference':
        throw new Refusal('unsupported', 'UNPIVOT');
      default:
        throw new Refusal('unsupported', reference.$type);
    }
  }

  private joined(left: FromItem, right: FromItem): FromItem {
    return {
      relations: [...left.relations, ...right.relations],
      columns: capped([...left.columns, ...right.columns]),
    };
  }

  private objectName(value: unknown): string[] {
    const name = typed(
      value,
      'SchemaObjectName',
      'ServerIdentifier DatabaseIdentifier SchemaIdentifier BaseIdentifier Count Identifiers',
    );
    return identifiers(name.Identifiers);
  }

  private table(reference: Node, ctes: Ctes): FromItem {
    if (reference.TableHints !== undefined) throw new Refusal('locking');
    const range = fields(reference, 'SchemaObject Alias');
    const parts = this.objectName(range.SchemaObject);
    const alias = range.Alias === undefined ? undefined : identifier(range.Alias);
    const written = parts.join('.');
    // `db..table` arrives with an empty middle part.
    if (parts.length > 2 || parts.includes('')) throw new Refusal('cross_database', written);
    const [first, second] = parts;
    if (first === undefined) throw new Refusal('unsupported', 'this table reference', 'statement');
    if (second === undefined) {
      return derivedItem(alias ?? first, this.names.cte(ctes, first));
    }
    if (['sys', 'information_schema'].includes(first.toLowerCase())) {
      throw new Refusal('system_catalog', written);
    }
    const table = this.names.table(first, second);
    this.read.set(JSON.stringify([table.schema, table.name]), {
      schema: table.schema,
      name: table.name,
    });
    if (alias !== undefined) return derivedItem(alias, table.columns);
    return { relations: [{ name: second, table, columns: table.columns }], columns: table.columns };
  }

  private column(value: Node, context: Context): void {
    if (value.ColumnType !== 'Regular') {
      throw new Refusal('unsupported', `the ${String(value.ColumnType)} column`, 'pseudo_column');
    }
    const reference = fields(value, 'ColumnType MultiPartIdentifier Collation');
    collation(reference);
    const parts = multiPart(reference.MultiPartIdentifier);
    if (parts.includes('')) throw new Refusal('cross_database', parts.join('.'));
    // T-SQL has no whole-row reference, so a bare name must not match a table or alias.
    const level = parts.length === 1 ? unnamed(context.level) : context.level;
    this.names.column(level, parts);
  }

  private call(value: Node, context: Context): void {
    const name = identifier(value.FunctionName);
    // A call with a target is a user-defined function, a CLR method or a property.
    if (value.CallTarget !== undefined) throw new Refusal('function_not_allowed', name);
    const key = /^\w+$/.test(name) ? name.toLowerCase() : '';
    if (SESSION_FUNCTIONS.has(key)) throw new Refusal('session_function', name);
    if (!FUNCTIONS.has(key)) throw new Refusal('function_not_allowed', name);

    const call = fields(
      value,
      'FunctionName Parameters UniqueRowFilter OverClause WithinGroupClause IgnoreRespectNulls ' +
        'TrimOptions Collation',
    );
    collation(call);
    if (call.TrimOptions !== undefined) identifier(call.TrimOptions);
    identifiers(call.IgnoreRespectNulls);

    let parameters = list(call.Parameters);
    if (DATE_PART_FUNCTIONS.has(key)) {
      const part = typed(parameters[0], 'IdentifierLiteral', 'LiteralType QuoteType Value');
      if (!DATE_PARTS.has(text(part.Value).toLowerCase())) {
        throw new Refusal('unsupported', text(part.Value));
      }
      parameters = parameters.slice(1);
    }
    for (const parameter of parameters) {
      const argument = node(parameter);
      // COUNT(*)
      const star =
        argument.$type === 'ColumnReferenceExpression' && argument.ColumnType === 'Wildcard';
      if (star && (key === 'count' || key === 'count_big')) fields(argument, 'ColumnType');
      else this.expression(argument, context);
    }

    if (call.WithinGroupClause !== undefined) {
      const group = typed(call.WithinGroupClause, 'WithinGroupClause', 'OrderByClause');
      this.order(group.OrderByClause, context, []);
    }
    if (call.OverClause !== undefined) {
      const over = typed(
        call.OverClause,
        'OverClause',
        'WindowName Partitions OrderByClause WindowFrameClause',
      );
      this.window(over, context);
    }
  }

  private type(value: unknown): void {
    const type = node(value);
    const written = this.objectName(type.Name).join('.');
    if (type.$type !== 'SqlDataTypeReference' || !TYPES.has(String(type.SqlDataTypeOption))) {
      throw new Refusal('type_not_allowed', written || type.$type);
    }
    fields(type, 'SqlDataTypeOption Name Parameters');
    if (this.objectName(type.Name).length !== 1) throw new Refusal('type_not_allowed', written);
    for (const parameter of list(type.Parameters)) {
      const size = node(parameter);
      if (size.$type !== 'IntegerLiteral' && size.$type !== 'MaxLiteral') {
        throw new Refusal('type_not_allowed', written);
      }
      fields(size, 'LiteralType Value');
    }
  }

  private optional(value: unknown, context: Context): void {
    if (value !== undefined) this.expression(value, context);
  }

  /** A scalar expression or a condition. */
  private expression(value: unknown, context: Context): void {
    const expr = node(value);
    const read = (known: string) => {
      const checked = fields(expr, `${known} Collation`);
      collation(checked);
      return checked;
    };
    const each = (entries: unknown) => {
      for (const entry of list(entries)) this.expression(entry, context);
    };
    const one = (entry: unknown) => this.expression(entry, context);
    const allow = (set: ReadonlySet<string>, operator: unknown) => {
      if (!set.has(String(operator))) throw new Refusal('operator_not_allowed', String(operator));
    };

    switch (expr.$type) {
      case 'IntegerLiteral':
      case 'NumericLiteral':
      case 'RealLiteral':
      case 'MoneyLiteral':
      case 'BinaryLiteral':
      case 'NullLiteral':
        read('LiteralType Value');
        return;
      case 'StringLiteral':
        read(STRING_FIELDS);
        return;
      case 'ColumnReferenceExpression':
        this.column(expr, context);
        return;
      case 'ParenthesisExpression':
        one(read('Expression').Expression);
        return;
      case 'UnaryExpression': {
        const unary = read('UnaryExpressionType Expression');
        allow(UNARY_OPERATORS, unary.UnaryExpressionType);
        one(unary.Expression);
        return;
      }
      case 'BinaryExpression': {
        const binary = read('BinaryExpressionType FirstExpression SecondExpression');
        allow(BINARY_OPERATORS, binary.BinaryExpressionType);
        one(binary.FirstExpression);
        one(binary.SecondExpression);
        return;
      }
      case 'FunctionCall':
        this.call(expr, context);
        return;
      case 'LeftFunctionCall':
      case 'RightFunctionCall':
        each(read('Parameters').Parameters);
        return;
      case 'CoalesceExpression':
        each(read('Expressions').Expressions);
        return;
      case 'NullIfExpression':
      case 'DistinctPredicate': {
        const pair = read('FirstExpression SecondExpression IsNot');
        one(pair.FirstExpression);
        one(pair.SecondExpression);
        return;
      }
      case 'IIfCall': {
        const call = read('Predicate ThenExpression ElseExpression');
        one(call.Predicate);
        one(call.ThenExpression);
        one(call.ElseExpression);
        return;
      }
      case 'SearchedCaseExpression':
      case 'SimpleCaseExpression': {
        const cases = read('InputExpression WhenClauses ElseExpression');
        this.optional(cases.InputExpression, context);
        for (const entry of list(cases.WhenClauses)) {
          const when = node(entry);
          if (when.$type !== 'SearchedWhenClause' && when.$type !== 'SimpleWhenClause') {
            throw new Refusal('unsupported', when.$type);
          }
          fields(when, 'WhenExpression ThenExpression');
          one(when.WhenExpression);
          one(when.ThenExpression);
        }
        this.optional(cases.ElseExpression, context);
        return;
      }
      case 'CastCall':
      case 'TryCastCall': {
        const cast = read('DataType Parameter');
        this.type(cast.DataType);
        one(cast.Parameter);
        return;
      }
      case 'ConvertCall':
      case 'TryConvertCall': {
        const convert = read('DataType Parameter Style');
        this.type(convert.DataType);
        one(convert.Parameter);
        this.optional(convert.Style, context);
        return;
      }
      case 'AtTimeZoneCall': {
        const zone = read('DateValue TimeZone');
        one(zone.DateValue);
        one(zone.TimeZone);
        return;
      }
      case 'ParameterlessCall': {
        const call = String(read('ParameterlessCallType').ParameterlessCallType);
        if (call !== 'CurrentTimestamp' && call !== 'CurrentDate') {
          throw new Refusal('session_function', call);
        }
        return;
      }
      case 'GlobalVariableExpression':
        throw new Refusal('session_function', text(expr.Name));
      case 'NextValueForExpression':
        throw new Refusal('function_not_allowed', 'NEXT VALUE FOR');
      case 'ScalarSubquery':
        this.query(read('QueryExpression').QueryExpression, context.level, context.ctes);
        return;
      case 'ExistsPredicate':
        one(read('Subquery').Subquery);
        return;
      case 'BooleanBinaryExpression': {
        const binary = read('BinaryExpressionType FirstExpression SecondExpression');
        one(binary.FirstExpression);
        one(binary.SecondExpression);
        return;
      }
      case 'BooleanNotExpression':
      case 'BooleanParenthesisExpression':
        one(read('Expression').Expression);
        return;
      case 'BooleanComparisonExpression': {
        const comparison = read('ComparisonType FirstExpression SecondExpression');
        allow(COMPARISONS, comparison.ComparisonType);
        one(comparison.FirstExpression);
        one(comparison.SecondExpression);
        return;
      }
      case 'BooleanIsNullExpression':
        one(read('IsNot Expression').Expression);
        return;
      case 'BooleanTernaryExpression': {
        const between = read(
          'TernaryExpressionType FirstExpression SecondExpression ThirdExpression',
        );
        one(between.FirstExpression);
        one(between.SecondExpression);
        one(between.ThirdExpression);
        return;
      }
      case 'InPredicate': {
        const predicate = read('Expression Values Subquery NotDefined');
        one(predicate.Expression);
        each(predicate.Values);
        this.optional(predicate.Subquery, context);
        return;
      }
      case 'LikePredicate': {
        const like = read('FirstExpression SecondExpression EscapeExpression NotDefined');
        one(like.FirstExpression);
        one(like.SecondExpression);
        this.optional(like.EscapeExpression, context);
        return;
      }
      case 'SubqueryComparisonPredicate': {
        const comparison = read(
          'Expression ComparisonType Subquery SubqueryComparisonPredicateType',
        );
        allow(COMPARISONS, comparison.ComparisonType);
        one(comparison.Expression);
        one(comparison.Subquery);
        return;
      }
      case 'VariableReference':
        throw new Refusal('unsupported', text(expr.Name));
      default:
        throw new Refusal('unsupported', expr.$type);
    }
  }
}

const STRING_FIELDS = 'LiteralType Value IsNational IsLargeObject Collation';

/** The same levels, with relation names that no identifier can equal. */
function unnamed(level: Level | null): Level {
  if (!level) return { parent: null, items: [] };
  return {
    parent: level.parent && unnamed(level.parent),
    items: level.items.map((item) => ({
      columns: item.columns,
      relations: item.relations.map((relation) => ({ ...relation, name: '' })),
    })),
  };
}

export async function guardTsql(
  sql: string,
  tables: readonly Table[],
  service: ParserService,
): Promise<TableName[]> {
  // SQL Server removes a backslash that ends a line, so it would not read the text as parsed.
  if (/\\[\r\n]/.test(sql))
    throw new Refusal('syntax', 'a backslash ends a line', 'backslash_line');

  const script = typed(await parseTsql(sql, service), 'TSqlScript', 'Batches TrailingGoCount');
  if (script.TrailingGoCount !== 0) throw new Refusal('unsupported', 'GO');
  const statements = list(script.Batches).flatMap((batch) =>
    list(typed(batch, 'TSqlBatch', 'Statements').Statements),
  );
  const [statement, ...others] = statements;
  if (!statement) throw new Refusal('syntax', 'there is no statement', 'no_statement');
  if (others.length > 0) throw new Refusal('multiple_statements');

  /*
   * Names compare exactly. SQL Server compares them by the database's collation, which may or
   * may not ignore case, accents or width. A name written exactly as the snapshot holds it
   * means that object under every collation; any other spelling is doubtful and is refused.
   */
  const walker = new Walker(new Names(tables, (name) => name));
  walker.statement(node(statement));
  return [...walker.read.values()];
}
