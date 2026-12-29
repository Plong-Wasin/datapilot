// Charts are drawn here without a library. Bars and legends are HTML, so long Thai labels wrap;
// a float is made from a value only to decide where its mark goes.
import { type ChartKind, MAX_PIE_SLICES } from '@datapilot/answer-ui';
import { fill, useI18n } from '@/i18n';
import { axis, position, tickFormat } from './axis';
import { type Column, formatter, type Value } from './format';
import { useMessages } from './messages';
import { INKS, Plot, place, type Series } from './plot';
import { type ResultData, useAnswerTimeZone } from './results';
import { ResultTable, Truncated, ValueText } from './table';

export const MAX_BARS = 30;
/** Series further apart than this cannot be read on one axis. */
const APART = 20;

/** Whether the largest values of the series differ too much for one axis. */
function farApart(rows: Value[][], series: Series[]) {
  const largest = series.map(({ index }) =>
    rows.reduce((found, row) => Math.max(found, Math.abs(place(row[index] ?? null) ?? 0)), 0),
  );
  return Math.max(...largest) > APART * Math.min(...largest);
}

// Petrol, amber, violet, green, rose and slate, each readable on both surfaces.
const FILLS = [
  'bg-[#0d5c75] dark:bg-[#63c3de]',
  'bg-[#a35c00] dark:bg-[#f0b45a]',
  'bg-[#6b4fa3] dark:bg-[#b9a3ee]',
  'bg-[#2e7d4f] dark:bg-[#7fd0a0]',
  'bg-[#a8385a] dark:bg-[#f092ac]',
  'bg-[#5b6b7a] dark:bg-[#aebdcb]',
];
function Legend({ series }: { series: Series[] }) {
  if (series.length < 2) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {series.map(({ column, label, ink }) => (
        <li key={column.name} className="flex items-center gap-2">
          <span aria-hidden className={`size-3 rounded-sm ${FILLS[ink]}`} />
          {label}
        </li>
      ))}
    </ul>
  );
}

function Bars({ rows, labels, series }: { rows: Value[][]; labels: string[]; series: Series[] }) {
  const t = useMessages();
  const { language } = useI18n();
  const timeZone = useAnswerTimeZone();
  const values = rows.flatMap((row) => series.map(({ index }) => place(row[index] ?? null) ?? 0));
  const scale = axis(values, { zero: true });
  const format = tickFormat(scale, language);
  // A bar chart runs along: the smallest end of the scale is on the left.
  const along = (value: number) => (1 - position(value, scale)) * 100;
  return (
    <div className="grid min-w-0 gap-2">
      <div aria-hidden className="relative h-5 text-sm text-muted-foreground tabular-nums">
        {scale.ticks.map((tick, at) => (
          <span
            key={tick}
            data-tick
            className={`absolute whitespace-nowrap ${at === 0 ? '' : at === scale.ticks.length - 1 ? '-translate-x-full' : '-translate-x-1/2'}`}
            style={{ left: `${along(tick)}%` }}
          >
            {format(tick)}
          </span>
        ))}
      </div>
      <ul className="grid gap-3">
        {rows.map((row, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place.
          <li key={at} className="grid gap-1">
            <span className="text-sm break-words">{labels[at]}</span>
            {series.map(({ column, index, label, ink }) => {
              const value = place(row[index] ?? null) ?? 0;
              return (
                <div key={column.name} className="grid gap-1">
                  {/* Every track is the full width, so all share the scale above. */}
                  <div aria-hidden className="relative h-3">
                    {scale.ticks.map((tick) => (
                      <span
                        key={tick}
                        data-grid
                        className={`absolute -inset-y-1 w-px ${tick === 0 ? 'bg-input' : 'bg-border'}`}
                        style={{ left: `${along(tick)}%` }}
                      />
                    ))}
                    <div
                      data-bar
                      className={`absolute inset-y-0 rounded-sm ${FILLS[ink]}`}
                      style={{
                        left: `${along(Math.min(value, 0))}%`,
                        width: `${along(Math.max(value, 0)) - along(Math.min(value, 0))}%`,
                      }}
                    />
                  </div>
                  <span className="text-sm tabular-nums break-all">
                    {series.length > 1 ? <span className="sr-only">{label}: </span> : null}
                    <ValueText
                      shown={formatter(column, [], language, timeZone)(row[index] ?? null)}
                    />
                  </span>
                </div>
              );
            })}
          </li>
        ))}
      </ul>
      <p className="sr-only">{fill(t.scale, { from: format(scale.min), to: format(scale.max) })}</p>
    </div>
  );
}

function Pie({
  rows,
  labels,
  one,
  label,
}: {
  rows: Value[][];
  labels: string[];
  one: Series;
  label: string;
}) {
  const { language } = useI18n();
  const timeZone = useAnswerTimeZone();
  const format = formatter(one.column, [], language, timeZone);
  const sizes = rows.map((row) => place(row[one.index] ?? null) ?? 0);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  let before = 0;
  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg
        viewBox="0 0 42 42"
        role="img"
        aria-label={label}
        className="size-40 shrink-0 -rotate-90"
      >
        {sizes.map((size, at) => {
          const share = (size / total) * 100;
          const offset = -before;
          before += share;
          return (
            // A circle of circumference 100: each dash is one slice.
            <circle
              // biome-ignore lint/suspicious/noArrayIndexKey: slices have no identity but their row.
              key={at}
              cx="21"
              cy="21"
              r="15.915"
              fill="none"
              strokeWidth="9"
              stroke="currentColor"
              strokeDasharray={`${Math.max(share - 0.6, 0)} ${100 - Math.max(share - 0.6, 0)}`}
              strokeDashoffset={offset}
              className={INKS[at]}
            />
          );
        })}
      </svg>
      <ul className="grid min-w-48 flex-1 gap-1">
        {rows.map((row, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place.
          <li key={at} className="flex items-start gap-2">
            <span aria-hidden className={`mt-1.5 size-3 shrink-0 rounded-sm ${FILLS[at]}`} />
            <span className="min-w-0 flex-1 break-words">{labels[at]}</span>
            <span className="tabular-nums break-all">
              <ValueText shown={format(row[one.index] ?? null)} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A pie shows shares of one whole: say why these values cannot be read as one. */
function whyNoPie(data: ResultData, index: number) {
  const sizes = data.rows.map((row) => place(row[index] ?? null) ?? 0);
  if (sizes.some((size) => size < 0)) return 'pieNegative';
  if (data.rows.length > MAX_PIE_SLICES) return 'pieTooMany';
  if (data.truncated) return 'pieTruncated';
  return sizes.some((size) => size > 0) ? null : 'pieNothing';
}

export function Chart({
  data,
  kind,
  x,
  y,
  title,
  labels: named,
  table,
}: {
  data: ResultData;
  kind: ChartKind;
  x: string;
  y: string[];
  title?: string | null;
  /** What the x column and each y column are called, in that order. */
  labels?: string[] | null;
  /** The columns of a table of the same result, shown in this chart's own table. */
  table?: { name: string; label?: string }[];
}) {
  const t = useMessages();
  const { language } = useI18n();
  const timeZone = useAnswerTimeZone();
  const series: Series[] = [x, ...y].map((name, at) => {
    const index = data.columns.findIndex((column) => column.name === name);
    return {
      index,
      column: data.columns[index] as Column,
      label: named?.[at] ?? name,
      ink: Math.max(at - 1, 0),
    };
  });
  const [first, ...values] = series as [Series, ...Series[]];
  if (series.some((each) => each.index < 0)) return <p>{t.missing}</p>;
  // Every column of the table this chart stands for, then any the chart draws and it lacked.
  const listed = [
    ...(table ?? []),
    ...series
      .filter((each) => !table?.some(({ name }) => name === each.column.name))
      .map((each) => ({ name: each.column.name, label: each.label })),
  ];
  const listedColumns = listed.map(({ name }) => name);
  // What the chart calls a column wins; a name it never labelled takes the table's label.
  const listedLabels = listed.map(({ name, label: own }) => {
    const drawn = [x, ...y].indexOf(name);
    return named?.[drawn] ?? own ?? name;
  });
  const label =
    title ||
    fill(t.chart, {
      columns: values.map((each) => each.label).join(', '),
      x: first.label,
    });
  if (data.rows.length === 0) {
    return (
      <figure className="grid gap-1">
        <figcaption className="font-semibold break-words">{label}</figcaption>
        <p className="text-muted-foreground">{t.noRows}</p>
      </figure>
    );
  }
  const one = values[0] as Series;
  const rows = kind === 'bar' ? data.rows.slice(0, MAX_BARS) : data.rows;
  const along = formatter(
    first.column,
    data.rows.map((row) => row[first.index] ?? null),
    language,
    timeZone,
  );
  const labels = rows.map((row) => along(row[first.index] ?? null)?.text ?? t.noValue);
  const draw = (drawn: Series[], name: string) =>
    kind === 'bar' ? (
      <Bars rows={rows} labels={labels} series={drawn} />
    ) : (
      <Plot rows={rows} labels={labels} series={drawn} area={kind === 'area'} name={name} />
    );
  const unreadable = kind === 'pie' ? whyNoPie(data, one.index) : null;
  return (
    <figure className="grid min-w-0 gap-3">
      <figcaption className="font-semibold break-words">{label}</figcaption>
      {unreadable ? (
        <>
          <p className="text-muted-foreground">{t[unreadable]}</p>
          <ResultTable data={data} columns={listedColumns} labels={listedLabels} />
        </>
      ) : (
        <>
          {kind === 'pie' ? (
            <Pie rows={rows} labels={labels} one={one} label={label} />
          ) : values.length > 1 && farApart(rows, values) ? (
            values.map((each) => (
              <div key={each.column.name} data-series className="grid min-w-0 gap-2">
                <p className="text-sm font-medium break-words">{each.label}</p>
                {draw([each], `${label}: ${each.label}`)}
              </div>
            ))
          ) : (
            <>
              <Legend series={values} />
              {draw(values, label)}
            </>
          )}
          {rows.length < data.rows.length ? (
            <p className="text-sm text-muted-foreground">
              {fill(t.firstOnly, { shown: String(rows.length), total: String(data.rows.length) })}
            </p>
          ) : null}
          <Truncated data={data} />
          {/* The same numbers for a screen reader, or for reading them exactly. */}
          <details>
            <summary className="min-h-11 cursor-pointer content-center text-primary">
              {t.asTable}
            </summary>
            <ResultTable
              data={{ ...data, truncated: false }}
              columns={listedColumns}
              labels={listedLabels}
            />
          </details>
        </>
      )}
    </figure>
  );
}
