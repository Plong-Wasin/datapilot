import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { fill } from '@/i18n';
import { formatValue, isNumeric } from './format';
import { useMessages } from './messages';
import type { ResultData } from './results';

export const PAGE_SIZE = 20;

export function NoValue() {
  const t = useMessages();
  return (
    <span className="text-muted-foreground">
      <span aria-hidden>—</span>
      <span className="sr-only">{t.noValue}</span>
    </span>
  );
}

export function Truncated({ data }: { data: ResultData }) {
  const t = useMessages();
  if (!data.truncated) return null;
  return (
    <p className="text-sm text-notice-foreground bg-notice rounded-md px-3 py-2">{t.truncated}</p>
  );
}

export function ResultTable({
  data,
  columns,
  title,
}: {
  data: ResultData;
  /** Column names to show, in order; all when absent. */
  columns?: string[] | null;
  title?: string | null;
}) {
  const t = useMessages();
  const caption = useId();
  const [page, setPage] = useState(0);
  const shown = columns
    ? columns.map((name) => data.columns.findIndex((column) => column.name === name))
    : data.columns.map((_, index) => index);
  if (shown.some((index) => index < 0)) return <p>{t.missing}</p>;
  if (data.rows.length === 0) {
    return (
      <div className="grid gap-1">
        {title ? <p className="font-semibold">{title}</p> : null}
        <p className="text-muted-foreground">{t.noRows}</p>
      </div>
    );
  }
  const last = Math.ceil(data.rows.length / PAGE_SIZE) - 1;
  const at = Math.min(page, last);
  const from = at * PAGE_SIZE;
  const rows = data.rows.slice(from, from + PAGE_SIZE);
  return (
    <div className="grid min-w-0 gap-2">
      {title ? (
        <p id={caption} className="font-semibold break-words">
          {title}
        </p>
      ) : null}
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a region that scrolls must be reachable by keyboard. */}
      <section tabIndex={0} aria-label={title || t.table} className="max-w-full overflow-x-auto">
        <table aria-labelledby={title ? caption : undefined} className="w-full border-collapse">
          <thead>
            <tr className="border-b border-input">
              {shown.map((index) => {
                const column = data.columns[index];
                return (
                  <th
                    key={index}
                    scope="col"
                    className={`px-3 py-2 align-bottom font-semibold ${isNumeric(column?.type ?? '') ? 'text-right' : 'text-left'}`}
                  >
                    {column?.name}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, offset) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place.
              <tr key={from + offset} className="border-b border-border">
                {shown.map((index) => {
                  const column = data.columns[index];
                  const value = column ? formatValue(row[index] ?? null, column) : null;
                  return (
                    <td
                      key={index}
                      className={`px-3 py-2 align-top ${isNumeric(column?.type ?? '') ? 'text-right tabular-nums whitespace-nowrap' : 'min-w-32 max-w-80 break-words'}`}
                    >
                      {value ?? <NoValue />}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {last > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground tabular-nums" aria-live="polite">
            {fill(t.rows, {
              from: String(from + 1),
              to: String(from + rows.length),
              total: String(data.rows.length),
            })}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" disabled={at === 0} onClick={() => setPage(at - 1)}>
              {t.previous}
            </Button>
            <Button variant="outline" disabled={at === last} onClick={() => setPage(at + 1)}>
              {t.next}
            </Button>
          </div>
        </div>
      ) : null}
      <Truncated data={data} />
    </div>
  );
}
