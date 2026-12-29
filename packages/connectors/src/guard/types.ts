export type Dialect = 'postgres' | 'tsql';

export interface TableName {
  schema: string;
  name: string;
}

/** An allowed table with its columns, in the order the schema snapshot holds them. */
export interface Table extends TableName {
  columns: readonly string[];
}

/** The internal service that parses T-SQL. */
export interface ParserService {
  url: string;
  /** How long to wait for it before refusing. */
  timeoutMs?: number;
}

export interface GuardOptions {
  dialect: Dialect;
  tables: readonly Table[];
  /** Needed for `tsql`; without it SQL Server queries are refused. */
  parser?: ParserService;
}

export type RefusalCode =
  | 'syntax'
  | 'too_long'
  | 'multiple_statements'
  | 'not_select'
  | 'unsupported'
  | 'into'
  | 'locking'
  | 'data_changing_cte'
  | 'cross_database'
  | 'system_catalog'
  | 'unqualified_table'
  | 'table_not_allowed'
  | 'unknown_column'
  | 'field_selection'
  | 'function_not_allowed'
  | 'session_function'
  | 'operator_not_allowed'
  | 'type_not_allowed'
  | 'dialect_unavailable'
  | 'parser_unavailable';

/**
 * What a screen translates a refusal by: the code, or a key of its own where one code covers
 * several things. Stable, so that a reader's language can follow it.
 */
export type RefusalReason =
  | RefusalCode
  | 'no_statement'
  | 'unsendable_characters'
  | 'backslash_line'
  | 'statement'
  | 'several_functions'
  | 'column_definitions'
  | 'generate_series_place'
  | 'for_xml_json'
  | 'join_hint'
  | 'pseudo_column';

export type GuardResult =
  | { ok: true; tables: TableName[] }
  /** `name` is what was refused, such as a table or a column: data, never a sentence. */
  | { ok: false; code: RefusalCode; reason: RefusalReason; name?: string; message: string };
