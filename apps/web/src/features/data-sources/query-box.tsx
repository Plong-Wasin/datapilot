import { type FormEvent, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Empty, ErrorText, Notice, Section } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { type Execution, type Place, sourceApi, sourcesApi } from './api';
import { Code, Failure, TextArea } from './controls';
import { Reason } from './reason';

type Value = string | number | boolean | null;
type Shown = {
  sql: string;
  report: Execution;
  columns: { name: string }[];
  rows: Value[][];
  total: number;
};

const PAGE = 100;

export function QueryBox(props: Place & { dataSourceId: string; example?: string }) {
  const { t } = useI18n();
  const words = t.dataSources.query;
  const [sql, setSql] = useState('');
  const [shown, setShown] = useState<Shown>();
  const { busy, error, run } = useAction();

  const page = (resultId: string, offset: number) =>
    call(
      sourcesApi(props)
        ['query-results']({ resultId })
        .get({ query: { offset, limit: PAGE } }),
    );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const statement = sql.trim() ? sql : (props.example ?? '');
    if (!statement) return;
    setSql(statement);
    setShown(undefined);
    await run(async () => {
      const report = await call(
        sourceApi(props, props.dataSourceId).queries.post({ sql: statement }),
      );
      const result = report.resultId ? await page(report.resultId, 0) : undefined;
      setShown({
        sql: statement,
        report,
        columns: result?.columns ?? [],
        rows: result?.rows ?? [],
        total: result?.totalRows ?? 0,
      });
    });
  }

  const more = () =>
    run(async () => {
      if (!shown?.report.resultId) return;
      const next = await page(shown.report.resultId, shown.rows.length);
      setShown({ ...shown, rows: [...shown.rows, ...next.rows] });
    });

  const report = shown?.report;
  return (
    <Section title={words.title}>
      <p className="max-w-prose text-muted-foreground">{words.help}</p>
      <form onSubmit={submit} className="grid gap-3">
        <TextArea
          label={words.sql}
          value={sql}
          placeholder={props.example}
          onChange={(event) => setSql(event.target.value)}
        />
        <Button type="submit" disabled={busy} className="justify-self-start">
          {busy ? words.running : words.run}
        </Button>
      </form>
      <ErrorText error={error} />
      {shown && report ? (
        <div className="grid min-w-0 gap-3">
          <Code label={words.ran}>{shown.sql}</Code>
          {report.error ? (
            <Failure title={report.outcome === 'refused' ? words.refused : words.failed}>
              <Reason code={report.error.code} message={report.error.message} />
            </Failure>
          ) : (
            <p role="status">
              {fill(words.rows, {
                count: String(report.rowCount ?? 0),
                ms: String(report.durationMs),
              })}
            </p>
          )}
          {report.truncated ? (
            <Notice>{fill(words.truncated, { shown: String(shown.rows.length) })}</Notice>
          ) : null}
          {report.outcome === 'succeeded' && shown.total === 0 ? (
            <Empty>{words.noRows}</Empty>
          ) : null}
          {shown.rows.length > 0 ? (
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a wide table scrolls by keyboard too.
            <section aria-label={words.result} tabIndex={0} className="max-h-96 overflow-auto">
              <table className="min-w-full border-y border-border text-sm tabular-nums">
                <thead className="sticky top-0 bg-muted text-left">
                  <tr>
                    {shown.columns.map((column, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: names may repeat.
                      <th key={index} scope="col" className="px-3 py-2 font-semibold">
                        {column.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {shown.rows.map((row, at) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity.
                    <tr key={at}>
                      {row.map((value, index) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                        <td key={index} className="max-w-xs px-3 py-2 align-top break-words">
                          {value === null ? (
                            <span className="text-muted-foreground">{words.empty}</span>
                          ) : (
                            String(value)
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ) : null}
          {shown.rows.length < shown.total ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void more()}
              className="justify-self-start"
            >
              {words.more}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Section>
  );
}
