import { describe, expect, test } from 'bun:test';
import {
  ANSWER_UI_EXAMPLE,
  ANSWER_UI_PROMPT,
  type Citations,
  COMPONENTS,
  isElement,
  MAX_COMPONENTS,
  MAX_PROGRAM_LENGTH,
  PENDING,
  partialTree,
  type Reason,
  validateProgram,
} from './index.ts';

const citations: Citations = {
  results: new Map([
    [
      'r1',
      {
        rowCount: 3,
        columns: [
          { name: 'month', type: 'date' },
          { name: 'net_sales', type: 'decimal' },
          { name: 'orders', type: 'bigint' },
        ],
      },
    ],
    [
      'many',
      {
        rowCount: 7,
        columns: [
          { name: 'n', type: 'integer' },
          { name: 's', type: 'string' },
        ],
      },
    ],
  ]),
  knowledgeVersionIds: new Set(['k1']),
};

const EVERY = `root = Stack([a, b, c, d, e, f, g, h])
a = Text("Sales, **net**")
b = MetricCard("Sales", "r1", "net_sales", 0)
c = Comparison("Orders", "r1", "orders", 1, "r1", "orders", 0)
d = Chart("bar", "r1", "month", ["net_sales", "orders"])
e = DataTable("r1", null, "Rows")
f = InsightCard("Up", "Sales rose.", ["r1"])
g = SqlPreview("r1")
h = KnowledgeCard("k1")`;

const one = (line: string) => `root = Stack([a])\na = ${line}`;

const BROKEN: [string, Reason, string][] = [
  ['nothing at all', 'empty', '  \n'],
  [
    'a program over the length cap',
    'too_large',
    `root = Stack([])${' '.repeat(MAX_PROGRAM_LENGTH)}`,
  ],
  ['lists nested past the depth cap', 'too_large', `root = Stack(${'['.repeat(20)}`],
  ['prose instead of a program', 'syntax', 'Here is the answer'],
  ['a code fence', 'syntax', '```\nroot = Stack([])\n```'],
  ['text after a statement', 'syntax', 'root = Stack([]) ;'],
  ['an unclosed call', 'syntax', 'root = Stack([a]'],
  ['a comment', 'syntax', 'root = Stack([]) # note'],
  ['a single quoted string', 'syntax', one("Text('x')")],
  ['a bad escape', 'syntax', one('Text("\\q")')],
  ['the same name twice', 'duplicate_statement', 'root = Stack([])\nroot = Stack([])'],
  ['no root', 'root', 'a = Text("x")'],
  ['a root that is not a Stack', 'root', 'root = Text("x")'],
  ['a name never defined', 'unresolved_reference', 'root = Stack([a])'],
  ['a name used twice', 'reused_reference', 'root = Stack([a, a])\na = Text("x")'],
  ['a line that contains itself', 'cycle', 'root = Stack([a])\na = Stack([a])'],
  ['a line nobody places', 'unused_statement', 'root = Stack([])\na = Text("x")'],
  ['an unknown component', 'unknown_component', one('Iframe("x")')],
  ['a component named like an object member', 'unknown_component', one('constructor()')],
  ['a function', 'function', one('Text(@Sum([1]))')],
  ['an action step', 'action', one('Text(@OpenUrl("https://x.test"))')],
  ['an Action call', 'action', one('Action([])')],
  ['a Query', 'query', one('Query("tool", null, [])')],
  ['a Mutation', 'mutation', one('Mutation("tool")')],
  ['a state variable', 'state', '$s = 1\nroot = Stack([])'],
  ['a state reference', 'state', one('Text($s)')],
  ['joined strings', 'expression', one('Text("a" + "b")')],
  ['a ternary', 'expression', one('Text(true ? "a" : "b")')],
  ['a member access', 'expression', one('Text(a.b)')],
  ['an object', 'expression', one('Text({})')],
  ['a missing argument', 'wrong_arguments', one('MetricCard("Sales", "r1")')],
  ['one argument too many', 'wrong_arguments', one('Text("a", "b")')],
  ['a number where text goes', 'wrong_arguments', one('Text(5)')],
  [
    'a chart kind that does not exist',
    'wrong_arguments',
    one('Chart("radar", "r1", "month", ["orders"])'),
  ],
  ['a fraction as a row', 'wrong_arguments', one('MetricCard("S", "r1", "orders", 0.5)')],
  ['text placed in a Stack', 'wrong_arguments', 'root = Stack(["loose"])'],
  ['a result the run does not cite', 'unknown_result', one('DataTable("r9")')],
  ['an insight on an uncited result', 'unknown_result', one('InsightCard("a", "b", ["r9"])')],
  ['a column the result lacks', 'unknown_column', one('DataTable("r1", ["profit"])')],
  ['a chart of a date', 'column_type', one('Chart("line", "r1", "orders", ["month"])')],
  ['a comparison of text', 'column_type', one('Comparison("x", "many", "s", 0, "many", "n", 0)')],
  ['a row past the end', 'row_out_of_range', one('MetricCard("S", "r1", "orders", 3)')],
  [
    'a pie of two columns',
    'chart_shape',
    one('Chart("pie", "r1", "month", ["orders", "net_sales"])'),
  ],
  ['a pie with too many slices', 'chart_shape', one('Chart("pie", "many", "s", ["n"])')],
  ['a column drawn twice', 'chart_shape', one('Chart("bar", "r1", "month", ["orders", "orders"])')],
  ['knowledge the run did not use', 'unknown_knowledge', one('KnowledgeCard("k9")')],
];

describe('validateProgram', () => {
  test('accepts a program that uses every component', () => {
    expect(validateProgram(EVERY, citations)).toMatchObject({ ok: true });
    for (const name of Object.keys(COMPONENTS)) expect(EVERY).toContain(`${name}(`);
  });

  test.each(BROKEN)('refuses %s as %s', (_what, reason, program) => {
    const result = validateProgram(program, citations);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.refusals[0]?.reason).toBe(reason);
      expect(result.refusals[0]?.message).toBeTruthy();
    }
  });
});

test('the prompt names every component and its example is valid', () => {
  for (const name of Object.keys(COMPONENTS)) expect(ANSWER_UI_PROMPT).toContain(`${name}(`);
  expect(validateProgram(ANSWER_UI_EXAMPLE)).toMatchObject({ ok: true });
});

test('a half-written program holds a place for each line still to come', () => {
  expect(partialTree('root = Stack([a, b])')).toBeNull();
  const tree = partialTree('root = Stack([a, b])\na = Text("done")\nb = Text("ha');
  const children = tree?.props.children as unknown[];
  expect(children.filter(isElement).map((child) => child.props.text)).toEqual(['done', PENDING]);
});

test('labels name every column shown, and nothing else', () => {
  const one = (call: string) => validateProgram(`root = Stack([a])\na = ${call}`, citations);
  for (const call of [
    'Chart("line", "r1", "month", ["orders"], null, ["Month", "Orders"])',
    'DataTable("r1", ["month"], null, ["Month"])',
    'DataTable("r1", null, null, ["Month", "Net sales", "Orders"])',
    'MetricCard("Sales", "r1", "net_sales", 0, "THB")',
    'Comparison("Orders", "r1", "orders", 1, "r1", "orders", 0, "orders")',
  ]) {
    expect(one(call)).toMatchObject({ ok: true });
  }
  for (const call of [
    'Chart("line", "r1", "month", ["orders"], null, ["Month"])',
    'DataTable("r1", ["month"], null, ["Month", "Orders"])',
    'DataTable("r1", null, null, ["Month"])',
    'DataTable("r1", null, null, [1, 2, 3])',
    'MetricCard("Sales", "r1", "net_sales", 0, 5)',
  ]) {
    expect(one(call)).toMatchObject({ ok: false, refusals: [{ reason: 'wrong_arguments' }] });
  }
});

test('a program holds at most 40 components, and the model is told', () => {
  const texts = (count: number) => {
    const names = Array.from({ length: count }, (_, at) => `t${at}`);
    return [`root = Stack([${names.join(', ')}])`, ...names.map((n) => `${n} = Text("x")`)].join(
      '\n',
    );
  };
  // The root counts as one.
  expect(validateProgram(texts(MAX_COMPONENTS - 1))).toMatchObject({ ok: true });
  expect(validateProgram(texts(MAX_COMPONENTS))).toMatchObject({
    ok: false,
    refusals: [{ reason: 'too_large' }],
  });
  expect(MAX_COMPONENTS).toBe(40);
  expect(ANSWER_UI_PROMPT).toContain('at most 40 components');
  expect(ANSWER_UI_PROMPT).toContain('readable column labels');
});

test('a column whose name the result uses twice cannot be cited', () => {
  const twice = {
    results: new Map([
      [
        'r',
        {
          columns: ['name', 'name', 'total'].map((name) => ({ name, type: 'decimal' })),
          rowCount: 2,
        },
      ],
    ]),
  };
  const one = (call: string) => validateProgram(`root = Stack([a])\na = ${call}`, twice);
  for (const call of [
    'DataTable("r", ["name", "total"])',
    'MetricCard("Name", "r", "name", 0)',
    'Chart("bar", "r", "total", ["name"])',
    'Comparison("Change", "r", "total", 0, "r", "name", 1)',
  ]) {
    expect(one(call)).toMatchObject({ ok: false, refusals: [{ reason: 'ambiguous_column' }] });
  }
  expect(one('DataTable("r")')).toMatchObject({ ok: true });
});
