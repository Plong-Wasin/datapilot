import { Refusal } from './messages.ts';
import { guardPostgres } from './postgres/guard.ts';
import { guardTsql } from './tsql/guard.ts';
import type { GuardOptions, GuardResult } from './types.ts';

export { sqlShape } from './shape.ts';
export { TSQL_SESSION_SETTINGS } from './tsql/guard.ts';
export type {
  Dialect,
  GuardOptions,
  GuardResult,
  ParserService,
  RefusalCode,
  RefusalReason,
  Table,
  TableName,
} from './types.ts';

/** Far above any query a person or a model writes, and low enough to parse safely. */
const MAX_LENGTH = 100_000;

/**
 * Decides whether a statement only reads allowed tables. It never touches a database and never
 * rewrites: the caller runs the text that was passed in.
 */
export async function guard(sql: string, options: GuardOptions): Promise<GuardResult> {
  try {
    if (sql.length > MAX_LENGTH) throw new Refusal('too_long');
    // A NUL ends the text early for the parser, and a lone surrogate changes on the wire.
    if (sql.includes('\0') || !sql.isWellFormed()) {
      throw new Refusal(
        'syntax',
        'it holds characters that cannot be sent to a database',
        'unsendable_characters',
      );
    }
    if (options.dialect === 'postgres') {
      return { ok: true, tables: await guardPostgres(sql, options.tables) };
    }
    if (options.dialect !== 'tsql' || !options.parser) throw new Refusal('dialect_unavailable');
    return { ok: true, tables: await guardTsql(sql, options.tables, options.parser) };
  } catch (error) {
    // Fail closed: whatever cannot be checked is refused.
    const refusal =
      error instanceof Refusal ? error : new Refusal('unsupported', 'this statement', 'statement');
    const { code, reason, data: name, message } = refusal;
    return { ok: false, code, reason, ...(name !== undefined && { name }), message };
  }
}
