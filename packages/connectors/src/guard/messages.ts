import type { RefusalCode, RefusalReason } from './types.ts';

/** Each message names the refused thing and says what to do instead. */
const messages: Record<RefusalCode, (name: string) => string> = {
  syntax: (detail) => `The SQL could not be read (${detail}). Correct it and try again.`,
  too_long: () => 'The statement is too long or too deeply nested. Write a shorter query.',
  multiple_statements: () => 'Only one statement can run at a time. Send a single SELECT.',
  not_select: () => 'Only SELECT can run, because DataPilot only reads. Write a SELECT query.',
  unsupported: (name) => `"${name}" is not supported. Rewrite the query without it.`,
  into: () => 'SELECT INTO creates a table. Remove INTO to read the rows.',
  locking: () => 'Row locks such as FOR UPDATE are not allowed. Remove the locking clause.',
  data_changing_cte: () => 'A WITH query may only SELECT. Remove the part that changes data.',
  cross_database: (name) => `"${name}" names another database. Use schema.table only.`,
  system_catalog: (name) => `"${name}" is a system catalog. Query your own allowed tables.`,
  unqualified_table: (name) =>
    `"${name}" has no schema. Write it as schema.table, or define it with WITH first.`,
  table_not_allowed: (name) =>
    `"${name}" is not an allowed table. Use an allowed table, or ask a workspace admin to allow it.`,
  unknown_column: (name) =>
    `"${name}" is not a column that can be used here. Check the column name and the table alias.`,
  field_selection: () =>
    'Reading a field with (value).field is not allowed. Write alias.column instead.',
  function_not_allowed: (name) =>
    `The function "${name}" is not allowed. Use a built-in aggregate, date, text, math or JSON function.`,
  session_function: (name) =>
    `"${name}" reveals the database session and is not allowed. Remove it.`,
  operator_not_allowed: (name) => `The operator "${name}" is not allowed. Use a standard operator.`,
  type_not_allowed: (name) =>
    `Casting to "${name}" is not allowed. Cast to text, a number, a date or time, boolean or JSON.`,
  dialect_unavailable: () => 'Queries for this kind of database cannot run yet.',
  parser_unavailable: (reason) =>
    `SQL Server queries cannot be checked right now: the SQL parser ${reason}. Try again shortly.`,
};

/** The keys beside the codes. Typed, so that a new one cannot be left out. */
const own: Record<Exclude<RefusalReason, RefusalCode>, true> = {
  no_statement: true,
  unsendable_characters: true,
  backslash_line: true,
  statement: true,
  several_functions: true,
  column_definitions: true,
  generate_series_place: true,
  for_xml_json: true,
  join_hint: true,
  pseudo_column: true,
};

/** Every reason a refusal can carry, for a screen to translate. */
export const refusalReasons: string[] = [...Object.keys(messages), ...Object.keys(own)];

export class Refusal extends Error {
  readonly reason: RefusalReason;
  /** Only where it is data: a phrase of ours has a `reason` instead. */
  readonly data: string | undefined;

  constructor(
    readonly code: RefusalCode,
    name = '',
    reason?: RefusalReason,
  ) {
    super(messages[code](name));
    this.reason = reason ?? code;
    // Why the parser cannot be asked is a phrase of ours too.
    this.data = reason || code === 'parser_unavailable' ? undefined : name || undefined;
  }
}
