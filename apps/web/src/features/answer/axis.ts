// The value axis and the labels along a chart. Marks and labels are placed from the same scale,
// so a label cannot disagree with a mark.
import type { Language } from '@/i18n';
import type { Column, Value } from './format';
import { wallClock } from './wall-clock';

export interface Axis {
  min: number;
  max: number;
  ticks: number[];
}

const STEPS = [1, 2, 2.5, 5, 10];
/** About this many steps between the ends. */
const WANTED_STEPS = 4;

/** Round ticks around the values. With `zero`, the scale always holds zero. */
export function axis(values: number[], { zero }: { zero: boolean }): Axis {
  let low = Math.min(...values, ...(zero ? [0] : []));
  let high = Math.max(...values, ...(zero ? [0] : []));
  if (!(high > low)) {
    const pad = Math.abs(low) / 10 || 1;
    // A bar or area of nothing but zeros still grows upwards from zero.
    if (!(zero && low === 0)) low -= pad;
    high += pad;
  }
  const raw = (high - low) / WANTED_STEPS;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = (STEPS.find((each) => raw / power <= each) ?? 10) * power;
  const from = Math.floor(low / step);
  const to = Math.ceil(high / step);
  const ticks = Array.from({ length: to - from + 1 }, (_, at) =>
    Number(((from + at) * step).toPrecision(15)),
  );
  return { min: ticks[0] as number, max: ticks.at(-1) as number, ticks };
}

/** How far down the scale a value stands: 0 at the top, 1 at the bottom. */
export const position = (value: number, { min, max }: Axis) => (max - value) / (max - min);

/** Writes ticks exactly, shortened to words or letters when they are long. */
export function tickFormat({ min, max }: Axis, language: Language) {
  const format = new Intl.NumberFormat(language, {
    notation: Math.max(Math.abs(min), Math.abs(max)) >= 10_000 ? 'compact' : 'standard',
    maximumSignificantDigits: 15,
  });
  return (tick: number) => format.format(tick);
}

export const MONTH_COLUMN = /month|เดือน/i;
const MONTH_TEXT = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The labels of a month series in the reader's language, or `null` when it is not one. */
export function monthLabels(
  values: Value[],
  column: Column,
  language: Language,
  timeZone = 'UTC',
): string[] | null {
  const dated = ['date', 'timestamp', 'timestamptz'].includes(column.type);
  // Text such as `2026-01` can be a code, so the column has to say that it is a month.
  if (!dated && !(column.type === 'string' && MONTH_COLUMN.test(column.name))) return null;
  const format = new Intl.DateTimeFormat(language === 'th' ? 'th-TH' : 'en-GB', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const labels: string[] = [];
  for (const value of values) {
    if (!dated && !MONTH_TEXT.test(String(value))) return null;
    const read = wallClock(dated ? String(value) : `${value}-01`, timeZone);
    // Midnight on the first: a day's length divides what is left.
    if (read?.at.getUTCDate() !== 1 || read.at.getTime() % 86_400_000 !== 0) return null;
    labels.push(format.format(read.at));
  }
  return labels;
}

/**
 * Which of `count` evenly spaced points get a label of `label` pixels on a line `width` pixels
 * long. The first label starts at its point, the last point's ends there, the others are centred.
 */
export function labelIndexes(count: number, width: number, label: number): number[] {
  if (count <= 1) return count ? [0] : [];
  const step = width / (count - 1);
  // The first label reaches a whole width in, and the next reaches half a width back.
  const every = Math.max(1, Math.ceil((label * 1.5 + 8) / step));
  const shown = [0];
  for (let at = every; at < count; at += every) {
    const end = at === count - 1 ? at * step : at * step + label / 2;
    const start = at === count - 1 ? at * step - label : at * step - label / 2;
    if (end <= width + 0.01 && start >= label) shown.push(at);
  }
  // The last point is always named: its neighbours make room for it.
  const last = count - 1;
  if (shown.at(-1) !== last) {
    const from = width - label - 8;
    const endOf = (at: number) => (at ? at * step + label / 2 : label);
    while (shown.length > 1 && endOf(shown.at(-1) as number) > from) shown.pop();
    if (endOf(shown.at(-1) as number) <= from) shown.push(last);
  }
  return shown;
}
