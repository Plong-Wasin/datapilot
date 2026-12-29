export type Dialect = 'postgres' | 'tsql';

export interface TableName {
  schema: string;
  name: string;
}

/** An allowed table with its columns, in the order the schema snapshot holds them. */
export interface Table extends TableName {
  columns: readonly string[];
}

export interface GuardOptions {
  dialect: Dialect;
  tables: readonly Table[];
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
  | 'dialect_unavailable';

export type GuardResult =
  { ok: true; tables: TableName[] } | { ok: false; code: RefusalCode; message: string };
