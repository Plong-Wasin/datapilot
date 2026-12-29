import type { SourceType } from './api';

const words = (list: string) => new Set(list.split(' '));

// What each database reserves, so that a table of that name is quoted.
const RESERVED: Record<SourceType, Set<string>> = {
  postgresql: words(
    'all analyse analyze and any array as asc asymmetric authorization binary both case cast ' +
      'check collate collation column concurrently constraint create cross current_catalog ' +
      'current_date current_role current_schema current_time current_timestamp current_user ' +
      'default deferrable desc distinct do else end except false fetch for foreign freeze from ' +
      'full grant group having ilike in initially inner intersect into is isnull join lateral ' +
      'leading left like limit localtime localtimestamp natural not notnull null offset on only ' +
      'or order outer overlaps placing primary references returning right select session_user ' +
      'similar some symmetric system_user table tablesample then to trailing true union unique ' +
      'user using variadic verbose when where window with',
  ),
  sqlserver: words(
    'add all alter and any as asc authorization backup begin between break browse bulk by ' +
      'cascade case check checkpoint close clustered coalesce collate column commit compute ' +
      'constraint contains containstable continue convert create cross current current_date ' +
      'current_time current_timestamp current_user cursor database dbcc deallocate declare ' +
      'default delete deny desc disk distinct distributed double drop dump else end errlvl ' +
      'escape except exec execute exists exit external fetch file fillfactor for foreign ' +
      'freetext freetexttable from full function goto grant group having holdlock identity ' +
      'identity_insert identitycol if in index inner insert intersect into is join key kill ' +
      'left like lineno load merge national nocheck nonclustered not null nullif of off offsets ' +
      'on open opendatasource openquery openrowset openxml option or order outer over percent ' +
      'pivot plan precision primary print proc procedure public raiserror read readtext ' +
      'reconfigure references replication restore restrict return revert revoke right rollback ' +
      'rowcount rowguidcol rule save schema securityaudit select semantickeyphrasetable ' +
      'semanticsimilaritydetailstable semanticsimilaritytable session_user set setuser ' +
      'shutdown some statistics system_user table tablesample textsize then to top tran ' +
      'transaction trigger truncate try_convert tsequal union unique unpivot update updatetext ' +
      'use user values varying view waitfor when where while with within writetext',
  ),
};

function quoted(type: SourceType, name: string): string {
  // Upper case too: PostgreSQL reads an unquoted name in lower case.
  if (/^[a-z_][a-z0-9_]*$/.test(name) && !RESERVED[type].has(name)) return name;
  return type === 'sqlserver'
    ? `[${name.replaceAll(']', ']]')}]`
    : `"${name.replaceAll('"', '""')}"`;
}

export function exampleSql(type: SourceType, table: { schema: string; name: string }): string {
  return `SELECT * FROM ${quoted(type, table.schema)}.${quoted(type, table.name)}`;
}
