import { ChevronRight } from 'lucide-react';
import { Rows } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import type { AllowedTable } from './api';

/** Each allowed table with its columns and keys. */
export function AllowedTables({ tables }: { tables: AllowedTable[] }) {
  const { t } = useI18n();
  const words = t.dataSources.tables;
  if (tables.length === 0) return <p className="text-muted-foreground">{words.allowedNone}</p>;
  return (
    <Rows>
      {tables.map((table) => {
        const keys = (column: string) =>
          [
            table.primaryKey.includes(column) ? words.primary : null,
            ...table.foreignKeys
              .filter((fk) => fk.columns.includes(column))
              .map((fk) =>
                fill(words.references, { table: `${fk.referencedSchema}.${fk.referencedTable}` }),
              ),
          ]
            .filter(Boolean)
            .join(', ');
        return (
          <li key={`${table.schema}.${table.name}`}>
            <details className="group">
              <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 py-2">
                <ChevronRight aria-hidden className="size-4 shrink-0 group-open:rotate-90" />
                <span className="min-w-0 font-medium break-all">
                  {table.schema}.{table.name}
                </span>
                <span className="text-sm text-muted-foreground">
                  {table.kind === 'view' ? `${words.view} · ` : ''}
                  {fill(words.columns, { count: String(table.columns.length) })}
                </span>
              </summary>
              {table.kind === 'view' ? (
                <p className="pb-2 text-sm text-muted-foreground">{words.viewNote}</p>
              ) : null}
              <table className="mb-3 w-full table-fixed text-left text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th scope="col" className="py-1 pr-2">
                      {words.column}
                    </th>
                    <th scope="col" className="py-1 pr-2">
                      {words.type}
                    </th>
                    <th scope="col" className="py-1">
                      {words.key}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {table.columns.map((column) => (
                    <tr key={column.name} className="align-top break-words">
                      <td className="py-1 pr-2">{column.name}</td>
                      <td className="py-1 pr-2">
                        {column.dataType}
                        {column.nullable ? (
                          <span className="block text-muted-foreground">{words.optional}</span>
                        ) : null}
                      </td>
                      <td className="py-1">{keys(column.name)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </li>
        );
      })}
    </Rows>
  );
}
