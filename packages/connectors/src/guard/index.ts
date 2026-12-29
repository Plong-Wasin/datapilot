import { Refusal } from './messages.ts';
import { guardPostgres } from './postgres/guard.ts';
import type { GuardOptions, GuardResult } from './types.ts';

export type { Dialect, GuardOptions, GuardResult, RefusalCode, Table, TableName } from './types.ts';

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
      throw new Refusal('syntax', 'it holds characters that cannot be sent to a database');
    }
    if (options.dialect !== 'postgres') throw new Refusal('dialect_unavailable');
    return { ok: true, tables: await guardPostgres(sql, options.tables) };
  } catch (error) {
    // Fail closed: whatever cannot be checked is refused.
    const refusal = error instanceof Refusal ? error : new Refusal('unsupported', 'this statement');
    return { ok: false, code: refusal.code, message: refusal.message };
  }
}
