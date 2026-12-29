import { useI18n } from '@/i18n';
import type { Version } from './api';

export type Columns = { schema: string; table: string; columns: string[] };
export type Details = { sql?: string; unit?: string; from?: Columns; to?: Columns };

const side = ({ schema, table, columns }: Columns) => `${schema}.${table} (${columns.join(', ')})`;

export const tableNames = (references: Version['references']) =>
  references
    .filter((each) => !each.fromSql)
    .map((each) => [each.schema, each.table, each.column].filter(Boolean).join('.'));

/** A version as plain text, one field at a time: what is shown and what is compared. */
export function fieldsOf(version: Version) {
  const details = version.details as Details;
  return {
    title: version.title,
    body: version.body,
    unit: details.unit ?? '',
    sql: details.sql ?? '',
    tables: [
      ...(details.from && details.to ? [`${side(details.from)} = ${side(details.to)}`] : []),
      ...tableNames(version.references),
    ].join('\n'),
  };
}

export function ContentView({
  version,
  withoutBody,
}: {
  version: Version;
  /** When what it means is told elsewhere on the page. */
  withoutBody?: boolean;
}) {
  const t = useI18n().t.knowledge;
  const { body, unit, sql, tables } = fieldsOf(version);
  return (
    <div className="grid min-w-0 gap-4">
      {withoutBody ? null : (
        <p className="max-w-prose whitespace-pre-wrap text-lg [overflow-wrap:anywhere]">{body}</p>
      )}
      {unit ? (
        <p>
          <span className="font-medium">{t.unit}:</span> {unit}
        </p>
      ) : null}
      {sql ? (
        <figure className="grid min-w-0 gap-1">
          <figcaption className="font-medium">{t.sql}</figcaption>
          <pre className="whitespace-pre-wrap rounded-md bg-muted p-3 font-mono text-sm [overflow-wrap:anywhere]">
            {sql}
          </pre>
        </figure>
      ) : null}
      {tables ? (
        <div className="grid gap-1">
          <p className="font-medium">{t.tables}</p>
          <ul className="font-mono text-sm [overflow-wrap:anywhere]">
            {tables.split('\n').map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
