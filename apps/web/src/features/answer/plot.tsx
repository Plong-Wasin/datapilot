// The line and area charts. The plot is one control: pointing, touching or the arrow keys pick the
// nearest point, and its values are written below, so no value needs the table.
import { useEffect, useRef, useState } from 'react';
import { fill, useI18n } from '@/i18n';
import { type Axis, axis, labelIndexes, position, tickFormat } from './axis';
import { type Column, formatter, type Value } from './format';
import { useMessages } from './messages';
import { useAnswerTimeZone } from './results';

export interface Series {
  column: Column;
  index: number;
  /** What the reader sees in place of the column's name. */
  label: string;
  /** Which colour and dash it is drawn in. */
  ink: number;
}

export const INKS = [
  'text-[#0d5c75] dark:text-[#63c3de]',
  'text-[#a35c00] dark:text-[#f0b45a]',
  'text-[#6b4fa3] dark:text-[#b9a3ee]',
  'text-[#2e7d4f] dark:text-[#7fd0a0]',
  'text-[#a8385a] dark:text-[#f092ac]',
  'text-[#5b6b7a] dark:text-[#aebdcb]',
];
/** Lines also differ by their dashes, not by colour alone. */
const DASHES = ['none', '8 4', '2 4', '12 4 2 4'];

const WIDTH = 600;
const HEIGHT = 220;
/** A little over the width of one character of small text. */
const CHARACTER = 8;
const NAMED_GAPS = 3;

export const place = (value: Value): number | null => {
  const number = value === null ? Number.NaN : Number(value);
  return Number.isFinite(number) ? number : null;
};

/** Says where the scale begins when it does not begin at zero. */
export function ScaleNote({ scale }: { scale: Axis }) {
  const t = useMessages();
  const format = tickFormat(scale, useI18n().language);
  if (scale.min <= 0 && scale.max >= 0) return null;
  return (
    <p className="text-sm text-muted-foreground">
      {scale.min > 0
        ? fill(t.startsAt, { value: format(scale.min) })
        : fill(t.endsAt, { value: format(scale.max) })}
    </p>
  );
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(WIDTH);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

export function Plot({
  rows,
  labels,
  series,
  area,
  name,
}: {
  rows: Value[][];
  /** What each row is called along the bottom. */
  labels: string[];
  series: Series[];
  area: boolean;
  name: string;
}) {
  const t = useMessages();
  const { language } = useI18n();
  const timeZone = useAnswerTimeZone();
  const [ref, width] = useWidth();
  const [picked, setPicked] = useState<number | null>(null);
  const numbers = series.map(({ index }) => rows.map((row) => place(row[index] ?? null)));
  const known = numbers.flat().filter((value) => value !== null);
  if (!known.length) return <p className="text-muted-foreground">{t.noValue}</p>;

  const scale = axis(known, { zero: area });
  const format = tickFormat(scale, language);
  const last = rows.length - 1;
  const share = (at: number) => (last ? at / last : 0.5);
  const down = (value: number) => position(value, scale) * HEIGHT;
  const percent = (value: number) => `${position(value, scale) * 100}%`;
  // An area is filled from zero, which its scale always holds.
  const base = down(0);
  /** The stretches between missing values: a gap is not drawn across. */
  const stretches = (values: (number | null)[]) => {
    const out: [number, number][][] = [[]];
    values.forEach((value, at) => {
      if (value === null) out.push([]);
      else out.at(-1)?.push([share(at) * WIDTH, down(value)]);
    });
    return out.filter((points) => points.length);
  };

  const describe = (at: number) => {
    const values = series.map(({ column, index, label }) => {
      const value =
        formatter(column, [], language, timeZone)(rows[at]?.[index] ?? null)?.text ?? t.noValue;
      return series.length > 1 ? `${label} ${value}` : value;
    });
    return `${labels[at]}: ${values.join(', ')}`;
  };
  const current = picked === null ? null : Math.min(picked, last);
  const pick = (at: number) => setPicked(Math.max(0, Math.min(last, at)));
  const pointAt = (event: React.PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width) pick(Math.round(((event.clientX - box.left) / box.width) * last));
  };

  const gaps = labels.filter((_, at) => numbers.some((values) => values[at] === null));
  const longest = Math.min(Math.max(...labels.map((label) => label.length)) * CHARACTER, width / 2);
  const along = labelIndexes(rows.length, width, longest);
  const widest = scale.ticks.map(format).reduce((a, b) => (b.length > a.length ? b : a));

  return (
    <div className="grid min-w-0 gap-1 text-sm text-muted-foreground tabular-nums">
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 pt-3">
        <div className="relative h-56">
          {/* Gives the column the width of the longest label. */}
          <span className="invisible" aria-hidden>
            {widest}
          </span>
          {scale.ticks.map((tick) => (
            <span
              key={tick}
              data-tick
              className="absolute right-0 -translate-y-1/2 whitespace-nowrap"
              style={{ top: percent(tick) }}
            >
              {format(tick)}
            </span>
          ))}
        </div>
        <div
          role="slider"
          tabIndex={0}
          aria-label={name}
          aria-valuemin={1}
          aria-valuemax={rows.length}
          aria-valuenow={(current ?? 0) + 1}
          aria-valuetext={describe(current ?? 0)}
          className="relative h-56 cursor-crosshair touch-pan-y"
          onFocus={() => setPicked((at) => at ?? 0)}
          onBlur={() => setPicked(null)}
          onPointerMove={pointAt}
          onPointerDown={pointAt}
          // A finger leaves as soon as it lifts; what it picked stays.
          onPointerLeave={(event) => event.pointerType === 'mouse' && setPicked(null)}
          onKeyDown={(event) => {
            const from = current ?? 0;
            const to = {
              ArrowLeft: from - 1,
              ArrowDown: from - 1,
              ArrowRight: from + 1,
              ArrowUp: from + 1,
              Home: 0,
              End: last,
            }[event.key];
            if (to === undefined) return;
            event.preventDefault();
            pick(to);
          }}
        >
          <svg
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            preserveAspectRatio="none"
            aria-hidden
            className="size-full overflow-visible"
          >
            {scale.ticks.map((tick) => (
              <line
                key={tick}
                data-grid
                x1="0"
                x2={WIDTH}
                y1={down(tick)}
                y2={down(tick)}
                className={tick === 0 ? 'stroke-input' : 'stroke-border'}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {numbers.map((values, which) => (
              <g key={series[which]?.column.name} className={INKS[series[which]?.ink ?? 0]}>
                {stretches(values).map((points) => {
                  const line = points.map((point) => point.join(',')).join(' ');
                  const [start, stop] = [points[0], points.at(-1)] as [number, number][];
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
                        strokeDasharray={DASHES[series[which]?.ink ?? 0]}
                        vectorEffect="non-scaling-stroke"
                      />
                    </g>
                  );
                })}
              </g>
            ))}
          </svg>
          {current === null ? null : (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 w-px bg-foreground/50"
              style={{ left: `${share(current) * 100}%` }}
            >
              {numbers.map((values, which) => {
                const value = values[current];
                return value === null || value === undefined ? null : (
                  <span
                    key={series[which]?.column.name}
                    className={`absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current ${INKS[series[which]?.ink ?? 0]}`}
                    style={{ top: percent(value) }}
                  />
                );
              })}
            </span>
          )}
        </div>
        <div />
        <div ref={ref} aria-hidden className="relative h-6">
          {along.map((at) => (
            <span
              key={at}
              className={`absolute top-1 truncate whitespace-nowrap ${at === 0 && last ? '' : at === last && last ? '-translate-x-full' : '-translate-x-1/2'}`}
              style={{ left: `${share(at) * 100}%`, maxWidth: longest }}
            >
              {labels[at]}
            </span>
          ))}
        </div>
      </div>
      <p data-testid="readout" aria-hidden className="min-h-6 break-words text-foreground">
        {current === null ? (
          <span className="text-muted-foreground">{t.readHint}</span>
        ) : (
          describe(current)
        )}
      </p>
      <ScaleNote scale={scale} />
      {gaps.length ? (
        <p>
          {fill(t.gap, {
            at: `${gaps.slice(0, NAMED_GAPS).join(', ')}${gaps.length > NAMED_GAPS ? '…' : ''}`,
          })}
        </p>
      ) : null}
    </div>
  );
}
