import type { SourceType } from './api';

export type Privilege = { kind: string; object: string | null };

/** The schema of a PostgreSQL finding, as its `object` names it. */
function schemaOf({ kind, object }: Privilege): string | undefined {
  if (!object) return undefined;
  if (kind === 'schema_create') return object;
  if (kind !== 'table_grant') return undefined;
  // `schema.table`, each part quoted by the database only when it has to be.
  const quoted = /^"((?:[^"]|"")*)"\./.exec(object)?.[1];
  return quoted === undefined ? object.slice(0, object.indexOf('.')) : quoted.replaceAll('""', '"');
}

/**
 * The schemas the SQL is written for, and whether they are all of them: a synced snapshot lists
 * every one, a finding names only those where the user can write.
 */
export function grantedSchemas(known: string[] = [], findings: Privilege[] = []) {
  const named = [...known, ...findings.map(schemaOf)].filter(
    (name): name is string => !!name && !/^(pg_|information_schema$)/.test(name),
  );
  const schemas = [...new Set(named)].sort();
  return {
    schemas: schemas.length > 0 ? schemas : ['public'],
    source: known.length > 0 ? 'snapshot' : schemas.length > 0 ? 'findings' : 'unknown',
  } as const;
}

/** SQL that makes a login which can read and write nothing. */
export function readOnlySql(type: SourceType, database: string, schemas = ['public']): string {
  if (type === 'sqlserver') {
    const name = `[${(database || 'your_database').replaceAll(']', ']]')}]`;
    return [
      `USE ${name};`,
      "CREATE LOGIN datapilot_reader WITH PASSWORD = '<choose a password>';",
      'CREATE USER datapilot_reader FOR LOGIN datapilot_reader;',
      // Reads every schema of the database, those made later too.
      'ALTER ROLE db_datareader ADD MEMBER datapilot_reader;',
    ].join('\n');
  }
  const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
  return [
    "CREATE ROLE datapilot_reader LOGIN PASSWORD '<choose a password>';",
    `GRANT CONNECT ON DATABASE ${quoted(database || 'your_database')} TO datapilot_reader;`,
    ...schemas.flatMap((schema) => [
      `GRANT USAGE ON SCHEMA ${quoted(schema)} TO datapilot_reader;`,
      `GRANT SELECT ON ALL TABLES IN SCHEMA ${quoted(schema)} TO datapilot_reader;`,
      `ALTER DEFAULT PRIVILEGES IN SCHEMA ${quoted(schema)} GRANT SELECT ON TABLES TO datapilot_reader;`,
    ]),
    '-- PostgreSQL 14 and older let every user create in public. To stop that:',
    '-- REVOKE CREATE ON SCHEMA public FROM PUBLIC;',
  ].join('\n');
}
