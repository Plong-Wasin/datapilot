// The part of OpenUI Lang a program may use: `name = value` lines, where a value is a string, a
// number, a boolean, null, a list, a component call or the name of another line. The parser of
// lang-core skips what it cannot read, so this reads every character first and fails closed.
import { isComponentName } from './schemas.ts';

export type Reason =
  | 'empty'
  | 'too_large'
  | 'syntax'
  | 'duplicate_statement'
  | 'root'
  | 'unresolved_reference'
  | 'reused_reference'
  | 'cycle'
  | 'unused_statement'
  | 'unknown_component'
  | 'function'
  | 'action'
  | 'query'
  | 'mutation'
  | 'state'
  | 'expression'
  | 'wrong_arguments'
  | 'unknown_result'
  | 'unknown_column'
  | 'ambiguous_column'
  | 'column_type'
  | 'row_out_of_range'
  | 'chart_shape'
  | 'unknown_knowledge';

export interface Refusal {
  reason: Reason;
  message: string;
  statement?: string;
}

export interface Statement {
  name: string;
  source: string;
  /** Names of the other statements this one places, in order. */
  refs: string[];
  /** The component at the head, when the value is a call. */
  call?: string;
}

export const MAX_PROGRAM_LENGTH = 20_000;
const MAX_DEPTH = 8;

const TOKEN =
  /[ \t\r]+|(\n)|("(?:[^"\\\n]|\\.)*")|(-?\d+(?:\.\d+)?)|([A-Za-z_]\w*)|([()[\],=])|([\s\S])/g;

type Kind = 'newline' | 'string' | 'number' | 'word' | 'mark' | 'other' | 'end';
interface Token {
  kind: Kind;
  text: string;
  at: number;
}

const KINDS = ['newline', 'string', 'number', 'word', 'mark', 'other'] as const;

function tokens(source: string): Token[] {
  const out: Token[] = [];
  for (const match of source.matchAll(TOKEN)) {
    const group = match.slice(1).findIndex((part) => part !== undefined);
    const kind = KINDS[group];
    if (kind) out.push({ kind, text: match[0], at: match.index });
  }
  out.push({ kind: 'end', text: '', at: source.length });
  return out;
}

const ACTION_STEPS = ['Run', 'ToAssistant', 'OpenUrl', 'Set', 'Reset'];
const CALLS: Record<string, Reason> = { Query: 'query', Mutation: 'mutation', Action: 'action' };

class Stop extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.message);
  }
}

/** What a character outside the allowed language stands for. */
function foreign(source: string, token: Token): Refusal {
  const rest = source.slice(token.at);
  if (token.text === '$') return { reason: 'state', message: 'State variables are not allowed' };
  if (token.text === '@') {
    const step = /^@(\w*)/.exec(rest)?.[1] ?? '';
    return ACTION_STEPS.includes(step)
      ? { reason: 'action', message: `The action @${step} is not allowed` }
      : { reason: 'function', message: `The function @${step} is not allowed` };
  }
  if ('+-*/%<>!&|?:.{}'.includes(token.text)) {
    return { reason: 'expression', message: `"${token.text}" is not allowed: write plain values` };
  }
  return { reason: 'syntax', message: `Unexpected character "${token.text}"` };
}

/**
 * Reads the statements of a program. It stops at the first thing it does not allow; the
 * statements before that are still returned, which is what a half-written program shows.
 */
export function readStatements(source: string): { statements: Statement[]; refusal?: Refusal } {
  const list = tokens(source);
  const statements: Statement[] = [];
  let at = 0;
  const peek = () => list[at] as Token;
  const take = () => list[at++] as Token;
  const skipLines = () => {
    while (peek().kind === 'newline') at++;
  };
  const refuse = (token: Token): never => {
    if (token.kind === 'other') throw new Stop(foreign(source, token));
    throw new Stop({
      reason: 'syntax',
      message: token.kind === 'end' ? 'The program ends too early' : `Unexpected "${token.text}"`,
    });
  };

  function items(close: ')' | ']', refs: string[], depth: number) {
    skipLines();
    while (peek().text !== close) {
      value(refs, depth + 1);
      skipLines();
      if (peek().text !== ',') break;
      at++;
      skipLines();
    }
    const end = take();
    if (end.text !== close) refuse(end);
  }

  /** Returns the component name when the value is a call. */
  function value(refs: string[], depth: number): string | undefined {
    if (depth > MAX_DEPTH) {
      throw new Stop({ reason: 'too_large', message: 'The program is nested too deeply' });
    }
    const token = take();
    if (token.kind === 'number') return;
    if (token.kind === 'string') {
      try {
        JSON.parse(token.text);
      } catch {
        refuse(token);
      }
      return;
    }
    if (token.text === '[') {
      items(']', refs, depth);
      return;
    }
    if (token.kind !== 'word') refuse(token);
    if (['true', 'false', 'null'].includes(token.text)) return;
    if (peek().text !== '(') {
      refs.push(token.text);
      return;
    }
    const special = Object.hasOwn(CALLS, token.text) ? CALLS[token.text] : undefined;
    if (special) {
      throw new Stop({ reason: special, message: `${token.text}() is not allowed` });
    }
    if (!isComponentName(token.text)) {
      throw new Stop({ reason: 'unknown_component', message: `Unknown component ${token.text}` });
    }
    at++;
    items(')', refs, depth);
    return token.text;
  }

  const seen = new Set<string>();
  let current: string | undefined;
  try {
    skipLines();
    while (peek().kind !== 'end') {
      const head = take();
      if (head.kind !== 'word') refuse(head);
      current = head.text;
      const equals = take();
      if (equals.text !== '=') refuse(equals);
      const refs: string[] = [];
      const call = value(refs, 0);
      const after = peek();
      if (after.kind !== 'newline' && after.kind !== 'end') refuse(after);
      if (seen.has(head.text)) {
        throw new Stop({
          reason: 'duplicate_statement',
          message: `${head.text} is defined twice`,
        });
      }
      seen.add(head.text);
      statements.push({ name: head.text, source: source.slice(head.at, after.at), refs, call });
      skipLines();
    }
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    return { statements, refusal: { ...error.refusal, statement: current } };
  }
  return { statements };
}
