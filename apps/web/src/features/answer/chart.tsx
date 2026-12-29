// Charts are drawn here without a library. Bars and legends are HTML, so long Thai labels wrap;
// a float is made from a value only to decide where its mark goes.
import { type ChartKind, MAX_PIE_SLICES } from '@datapilot/answer-ui';
import { fill } from '@/i18n';
import { type Column, formatValue, type Value } from './format';
import { useMessages } from './messages';
import type { ResultData } from './results';
import { NoValue, ResultTable, Truncated } from './table';

export const MAX_BARS = 30;

// Petrol, amber, violet, green, rose and slate, each readable on both surfaces.
const FILLS = [
  'bg-[#0d5c75] dark:bg-[#63c3de]',
  'bg-[#a35c00] dark:bg-[#f0b45a]',
  'bg-[#6b4fa3] dark:bg-[#b9a3ee]',
  'bg-[#2e7d4f] dark:bg-[#7fd0a0]',
  'bg-[#a8385a] dark:bg-[#f092ac]',
  'bg-[#5b6b7a] dark:bg-[#aebdcb]',
];
const INKS = [
  'text-[#0d5c75] dark:text-[#63c3de]',
  'text-[#a35c00] dark:text-[#f0b45a]',
  'text-[#6b4fa3] dark:text-[#b9a3ee]',
  'text-[#2e7d4f] dark:text-[#7fd0a0]',
  'text-[#a8385a] dark:text-[#f092ac]',
  'text-[#5b6b7a] dark:text-[#aebdcb]',
];
/** Lines also differ by their dashes, not by colour alone. */
const DASHES = ['none', '8 4', '2 4', '12 4 2 4'];

interface Series {
  column: Column;
  index: number;
}

const place = (value: Value): number | null => {
  const number = value === null ? Number.NaN : Number(value);
  return Number.isFinite(number) ? number : null;
};

function Legend({ series }: { series: Series[] }) {
  if (series.length < 2) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      {series.map(({ column }, at) => (
        <li key={column.name} className="flex items-center gap-2">
          <span aria-hidden className={`size-3 rounded-sm ${FILLS[at]}`} />
          {column.name}
        </li>
      ))}
    </ul>
  );
}

function Bars({ rows, x, series }: { rows: Value[][]; x: Series; series: Series[] }) {
  const values = rows.flatMap((row) => series.map(({ index }) => place(row[index] ?? null) ?? 0));
  const low = Math.min(0, ...values);
  const span = Math.max(0, ...values) - low || 1;
  const zero = (-low / span) * 100;
  return (
    <ul className="grid gap-3">
      {rows.map((row, at) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows have no identity but their place.
        <li key={`${at}:${String(row[x.index])}`} className="grid gap-1">
          <span className="text-sm break-words">
            {formatValue(row[x.index] ?? null, x.column) ?? <NoValue />}
          </span>
          {series.map(({ column, index }, which) => {
            const value = place(row[index] ?? null);
            const size = (Math.abs(value ?? 0) / span) * 100;
            return (
              <div key={column.name} className="flex flex-wrap items-center gap-x-3">
                <div aria-hidden className="relative h-3 min-w-24 flex-1">
                  <div
                    className={`absolute inset-y-0 rounded-sm ${FILLS[which]}`}
                    style={{
                      left: `${(value ?? 0) < 0 ? zero - size : zero}%`,
                      width: `${size}%`,
                    }}
                  />
                </div>
                <span className="text-sm tabular-nums break-all">
                  {series.length > 1 ? <span className="sr-only">{column.name}: </span> : null}
                  {formatValue(row[index] ?? null, column) ?? <NoValue />}
                </span>
              </div>
            );
          })}
        </li>
      ))}
    </ul>
  );
}

const WIDTH = 600;
const HEIGHT = 220;

function Lines({
  rows,
  x,
  series,
  area,
  label,
}: {
  rows: Value[][];
  x: Series;
  series: Series[];
  area: boolean;
  label: string;
}) {
  const numbers = series.map(({ index }) => rows.map((row) => place(row[index] ?? null)));
  const known = numbers.flat().filter((value) => value !== null);
  const low = Math.min(area ? 0 : Number.POSITIVE_INFINITY, ...known);
  const high = Math.max(area ? 0 : Number.NEGATIVE_INFINITY, ...known);
  const span = high - low || 1;
  const across = (at: number) => (rows.length === 1 ? WIDTH / 2 : (at / (rows.length - 1)) * WIDTH);
  const down = (value: number) => (high === low ? HEIGHT / 2 : ((high - value) / span) * HEIGHT);
  /** The stretches between missing values: a gap is not drawn across. */
  const stretches = (values: (number | null)[]) => {
    const out: [number, number][][] = [[]];
    values.forEach((value, at) => {
      if (value === null) out.push([]);
      else out.at(-1)?.push([across(at), down(value)]);
    });
    return out.filter((points) => points.length);
  };
  // The extremes as written in the result, not as floats.
  const written = (target: number) => {
    for (const [which, values] of numbers.entries()) {
      const at = values.indexOf(target);
      const one = series[which];
      if (at >= 0 && one) return formatValue(rows[at]?.[one.index] ?? null, one.column);
    }
    return null;
  };
  const end = (at: number) => formatValue(rows.at(at)?.[x.index] ?? null, x.column);
  const top = known.length ? written(Math.max(...known)) : null;
  const bottom = known.length ? written(Math.min(...known)) : null;
  return (
    <div className="grid gap-1 text-sm text-muted-foreground tabular-nums">
      <span className="break-all">{top}</span>
      <svg
        viewBox={`-4 -4 ${WIDTH + 8} ${HEIGHT + 8}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={label}
        className="h-56 w-full border-b border-input"
      >
        {numbers.map((values, which) => (
          <g key={series[which]?.column.name} className={INKS[which]}>
            {stretches(values).map((points) => {
              const line = points.map((point) => point.join(',')).join(' ');
              const [start, stop] = [points[0], points.at(-1)] as [number, number][];
              const base = down(Math.max(low, 0));
              return (
                <g key={line}>
                  {area ? (
                    <polygon
                      points={`${start?.[0]},${base} ${line} ${stop?.[0]},${base}`}
                      fill="currentColor"
                      opacity="0.18"
                    />
                  ) : null}
                  {/* A dot for a value with a gap on both sides: a line of no length. */}
                  <polyline
                    points={points.length === 1 ? `${line} ${line}` : line}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={points.length === 1 ? 8 : 2.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray={DASHES[which]}
                    vectorEffect="non-scaling-stroke"
                  />
                </g>
              );
            })}
          </g>
        ))}
      </svg>
      <span className="break-all">{bottom}</span>
      <div className="flex justify-between gap-4 break-words">
        <span>{end(0)}</span>
        {rows.length > 1 ? <span className="text-right">{end(-1)}</span> : null}
      </div>
    </div>
  );
}

function Pie({ rows, x, one, label }: { rows: Value[][]; x: Series; one: Series; label: string }) {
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
          <li key={`${at}:${String(row[x.index])}`} className="flex items-baseline gap-2">
            <span aria-hidden className={`size-3 shrink-0 self-center rounded-sm ${FILLS[at]}`} />
            <span className="min-w-0 flex-1 break-words">
              {formatValue(row[x.index] ?? null, x.column) ?? <NoValue />}
            </span>
            <span className="tabular-nums break-all">
              {formatValue(row[one.index] ?? null, one.column) ?? <NoValue />}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Chart({
  data,
  kind,
  x,
  y,
  title,
}: {
  data: ResultData;
  kind: ChartKind;
  x: string;
  y: string[];
  title?: string | null;
}) {
  const t = useMessages();
  const series = [x, ...y].map((name) => {
    const index = data.columns.findIndex((column) => column.name === name);
    return { index, column: data.columns[index] as Column };
  });
  const [first, ...values] = series as [Series, ...Series[]];
  if (series.some((each) => each.index < 0)) return <p>{t.missing}</p>;
  const label = title || fill(t.chart, { kind: t[kind], columns: y.join(', '), x });
  if (data.rows.length === 0) {
    return (
      <figure className="grid gap-1">
        <figcaption className="font-semibold break-words">{label}</figcaption>
        <p className="text-muted-foreground">{t.noRows}</p>
      </figure>
    );
  }
  const one = values[0] as Series;
  const sizes = data.rows.map((row) => place(row[one.index] ?? null));
  const unreadable =
    kind === 'pie' &&
    (data.rows.length > MAX_PIE_SLICES ||
      data.truncated ||
      sizes.some((size) => size !== null && size < 0) ||
      !sizes.some((size) => (size ?? 0) > 0));
  const rows = kind === 'bar' ? data.rows.slice(0, MAX_BARS) : data.rows;
  return (
    <figure className="grid min-w-0 gap-3">
      <figcaption className="font-semibold break-words">{label}</figcaption>
      {unreadable ? (
        <>
          <p className="text-muted-foreground">{t.noPie}</p>
          <ResultTable data={data} columns={[x, ...y]} />
        </>
      ) : (
        <>
          {kind === 'pie' ? (
            <Pie rows={rows} x={first} one={one} label={label} />
          ) : (
            <>
              <Legend series={values} />
              {kind === 'bar' ? (
                <Bars rows={rows} x={first} series={values} />
              ) : (
                <Lines rows={rows} x={first} series={values} area={kind === 'area'} label={label} />
              )}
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
            <ResultTable data={{ ...data, truncated: false }} columns={[x, ...y]} />
          </details>
        </>
      )}
    </figure>
  );
}
