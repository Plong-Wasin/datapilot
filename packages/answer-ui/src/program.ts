// Server validation of a program, and the tree a browser draws from the same reading of it.
import { createLibrary, createParser, defineComponent } from '@openuidev/lang-core';
import {
  COMPONENTS,
  type ComponentName,
  type Element,
  isComponentName,
  isElement,
  MAX_COMPONENTS,
  MAX_PIE_SLICES,
  type Props,
} from './schemas.ts';
import { MAX_PROGRAM_LENGTH, type Reason, type Refusal, readStatements } from './syntax.ts';

export { MAX_PROGRAM_LENGTH, type Reason, type Refusal } from './syntax.ts';

export interface CitedResult {
  columns: readonly { name: string; type: string }[];
  rowCount: number;
}

export interface Citations {
  /** The query results the agent run cites, by result id. */
  results: ReadonlyMap<string, CitedResult>;
  /** The knowledge versions the agent run used, by version id. */
  knowledgeVersionIds?: ReadonlySet<string>;
}

export type Validation = { ok: true; root: Element } | { ok: false; refusals: Refusal[] };

const library = createLibrary({
  root: 'Stack',
  components: Object.entries(COMPONENTS).map(([name, props]) =>
    defineComponent({ name, props, description: name, component: null }),
  ),
});
const parser = createParser(library.toJSONSchema(), 'Stack');

export const NUMERIC_TYPES: readonly string[] = ['integer', 'bigint', 'decimal', 'float'];

const fail = (reason: Reason, message: string, statement?: string): Validation => ({
  ok: false,
  refusals: [{ reason, message, statement }],
});

/**
 * Accepts or refuses a whole program. With `citations`, every id, column, row and type is also
 * checked against what the agent run read; without, only the program itself.
 */
export function validateProgram(program: string, citations?: Citations): Validation {
  if (program.length > MAX_PROGRAM_LENGTH) return fail('too_large', 'The program is too long');
  const { statements, refusal } = readStatements(program);
  if (refusal) return { ok: false, refusals: [refusal] };
  if (statements.length === 0) return fail('empty', 'The program is empty');

  const byName = new Map(statements.map((statement) => [statement.name, statement]));
  if (byName.get('root')?.call !== 'Stack') {
    return fail('root', 'The program needs a line `root = Stack([...])`');
  }
  // Each line is placed once: a program is a tree.
  const placed = new Set<string>();
  const open = new Set<string>();
  const walk = (name: string): Validation | undefined => {
    const statement = byName.get(name);
    if (!statement) return fail('unresolved_reference', `${name} is not defined`);
    if (open.has(name)) return fail('cycle', `${name} contains itself`, name);
    if (placed.has(name)) return fail('reused_reference', `${name} is used twice`, name);
    placed.add(name);
    open.add(name);
    for (const ref of statement.refs) {
      const failure = walk(ref);
      if (failure) return failure;
    }
    open.delete(name);
  };
  const broken = walk('root');
  if (broken) return broken;
  const unused = statements.find((statement) => !placed.has(statement.name));
  if (unused) return fail('unused_statement', `${unused.name} is not used`, unused.name);

  const parsed = parser.parse(program);
  const [error] = parsed.meta.errors;
  if (error) {
    const reason = error.code === 'unknown-component' ? 'unknown_component' : 'wrong_arguments';
    return fail(reason, error.message, error.statementId);
  }
  if (!parsed.root || parsed.meta.incomplete) return fail('syntax', 'The program is incomplete');

  const root = parsed.root as Element;
  if (countComponents(root) > MAX_COMPONENTS) {
    return fail('too_large', `The program holds more than ${MAX_COMPONENTS} components`);
  }
  const refusals: Refusal[] = [];
  check(root, citations, refusals);
  return refusals.length ? { ok: false, refusals } : { ok: true, root };
}

function countComponents(element: Element): number {
  const { children } = element.props;
  if (!Array.isArray(children)) return 1;
  return children.filter(isElement).reduce((sum, child) => sum + countComponents(child), 1);
}

function check(element: Element, citations: Citations | undefined, refusals: Refusal[]) {
  const name = element.typeName;
  const refuse = (reason: Reason, message: string) =>
    refusals.push({ reason, message: `${name}: ${message}` });
  if (!isComponentName(name)) return refuse('unknown_component', 'unknown component');
  const schema = COMPONENTS[name];
  const props = schema.safeParse(element.props);
  if (!props.success) {
    const issue = props.error.issues[0];
    return refuse('wrong_arguments', `${issue?.path.join('.')}: ${issue?.message}`);
  }
  if (name === 'Stack') {
    for (const child of element.props.children as unknown[]) {
      if (isElement(child)) check(child, citations, refusals);
      else refuse('wrong_arguments', 'holds components only');
    }
    return;
  }
  checkShape(name, props.data, refuse);
  if (citations) checkCitations(name, props.data, citations, refuse);
}

type Refuse = (reason: Reason, message: string) => void;

function checkShape(name: ComponentName, props: unknown, refuse: Refuse) {
  if (name === 'DataTable') {
    const { columns, labels } = props as Props<'DataTable'>;
    if (columns && labels && labels.length !== columns.length) {
      refuse('wrong_arguments', 'labels: one for each column shown');
    }
    return;
  }
  if (name !== 'Chart') return;
  const { kind, x, y, labels } = props as Props<'Chart'>;
  if (labels && labels.length !== y.length + 1) {
    refuse('wrong_arguments', 'labels: one for the x column and one for each y column');
  }
  if (kind === 'pie' && y.length !== 1) refuse('chart_shape', 'a pie has one value column');
  if (new Set(y).size !== y.length || y.includes(x)) {
    refuse('chart_shape', 'each column is drawn once');
  }
}

function checkCitations(name: ComponentName, props: unknown, citations: Citations, refuse: Refuse) {
  const result = (id: string) => {
    const found = citations.results.get(id);
    if (!found) refuse('unknown_result', `${id} is not a result this answer cites`);
    return found;
  };
  const column = (cited: CitedResult, wanted: string, numeric = false) => {
    const [found, second] = cited.columns.filter((each) => each.name === wanted);
    if (second) {
      refuse(
        'ambiguous_column',
        `the result has more than one column ${wanted}: query again and give each its own name with AS`,
      );
    } else if (!found) refuse('unknown_column', `the result has no column ${wanted}`);
    else if (numeric && !NUMERIC_TYPES.includes(found.type)) {
      refuse('column_type', `${wanted} is ${found.type}, not a number`);
    }
  };
  const cell = (id: string, wanted: string, row: number, numeric = false) => {
    const cited = result(id);
    if (!cited) return;
    column(cited, wanted, numeric);
    if (row >= cited.rowCount) refuse('row_out_of_range', `the result has no row ${row}`);
  };

  if (name === 'MetricCard') {
    const at = props as Props<'MetricCard'>;
    cell(at.resultId, at.column, at.row);
  } else if (name === 'Comparison') {
    const at = props as Props<'Comparison'>;
    cell(at.resultId, at.column, at.row, true);
    cell(at.baseResultId, at.baseColumn, at.baseRow, true);
  } else if (name === 'Chart') {
    const chart = props as Props<'Chart'>;
    const cited = result(chart.resultId);
    if (!cited) return;
    column(cited, chart.x);
    for (const each of chart.y) column(cited, each, true);
    if (chart.kind === 'pie' && cited.rowCount > MAX_PIE_SLICES) {
      refuse('chart_shape', `a pie takes at most ${MAX_PIE_SLICES} rows`);
    }
  } else if (name === 'DataTable') {
    const table = props as Props<'DataTable'>;
    const cited = result(table.resultId);
    if (!cited) return;
    for (const each of table.columns ?? []) column(cited, each);
    if (!table.columns && table.labels && table.labels.length !== cited.columns.length) {
      refuse('wrong_arguments', 'labels: one for each column of the result');
    }
  } else if (name === 'InsightCard') {
    for (const id of (props as Props<'InsightCard'>).resultIds) result(id);
  } else if (name === 'SqlPreview') {
    result((props as Props<'SqlPreview'>).resultId);
  } else if (name === 'KnowledgeCard') {
    const { versionId } = props as Props<'KnowledgeCard'>;
    if (!citations.knowledgeVersionIds?.has(versionId)) {
      refuse('unknown_knowledge', `${versionId} is not knowledge this answer used`);
    }
  }
}

/** Stands in the tree for a line that has not arrived yet. */
export const PENDING = '\u0001pending';

/**
 * What a program that is still being written can show: its finished lines, with a placeholder
 * for each line named but not yet written. A line is finished once a newline follows it.
 */
export function partialTree(program: string): Element | null {
  const finished = program.slice(0, program.lastIndexOf('\n') + 1);
  const { statements } = readStatements(finished.slice(0, MAX_PROGRAM_LENGTH));
  const lines = statements.map((statement) => statement.source);
  const known = new Set(statements.map((statement) => statement.name));
  if (!known.has('root')) return null;
  const pending = new Set(statements.flatMap((statement) => statement.refs));
  for (const name of pending) {
    if (!known.has(name)) lines.push(`${name} = Text(${JSON.stringify(PENDING)})`);
  }
  return parser.parse(lines.join('\n')).root as Element | null;
}

/** The results an element and its children name, each once. */
export function citedResultIds(element: Element, found = new Set<string>()): string[] {
  const { resultId, baseResultId, resultIds, children } = element.props;
  for (const id of [resultId, baseResultId, ...(Array.isArray(resultIds) ? resultIds : [])]) {
    if (typeof id === 'string') found.add(id);
  }
  if (Array.isArray(children)) {
    for (const child of children) if (isElement(child)) citedResultIds(child, found);
  }
  return [...found];
}
