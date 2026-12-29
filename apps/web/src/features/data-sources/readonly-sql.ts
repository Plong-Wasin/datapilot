import type { SourceType } from './api';

/** SQL that makes a login which can read one schema and write nothing. */
export function readOnlySql(type: SourceType, database: string): string {
  if (type === 'sqlserver') {
    const name = `[${(database || 'your_database').replaceAll(']', ']]')}]`;
    return [
      `USE ${name};`,
      "CREATE LOGIN datapilot_reader WITH PASSWORD = '<choose a password>';",
      'CREATE USER datapilot_reader FOR LOGIN datapilot_reader;',
      'ALTER ROLE db_datareader ADD MEMBER datapilot_reader;',
    ].join('\n');
  }
  const name = `"${(database || 'your_database').replaceAll('"', '""')}"`;
  return [
    "CREATE ROLE datapilot_reader LOGIN PASSWORD '<choose a password>';",
    `GRANT CONNECT ON DATABASE ${name} TO datapilot_reader;`,
    'GRANT USAGE ON SCHEMA public TO datapilot_reader;',
    'GRANT SELECT ON ALL TABLES IN SCHEMA public TO datapilot_reader;',
    'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO datapilot_reader;',
    '-- PostgreSQL 14 and older let every user create in public. To stop that:',
    '-- REVOKE CREATE ON SCHEMA public FROM PUBLIC;',
  ].join('\n');
}
