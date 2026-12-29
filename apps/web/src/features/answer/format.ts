// Numbers arrive as strings when a float would lose digits. They are formatted and compared as
// text and integers; a float is made only to place a mark on a chart.
import { NUMERIC_TYPES } from '@datapilot/answer-ui';
import type { Language } from '@/i18n';
import { monthLabels } from './axis';

export type Value = string | number | boolean | null;
export interface Column {
  name: string;
  type: string;
}

export const isNumeric = (type: string) => NUMERIC_TYPES.includes(type);

const PLAIN_NUMBER = /^(-?)(\d+)(\.\d+)?$/;
/** Numbers that name something, such as an id or a year, are not grouped. */
const NAMING_COLUMN = /(^|_)(id|no|code|year|ปี)$/i;

/** Decimals shown. The stored value stays in the `title` of what is drawn. */
const DECIMALS = 2;

/** A float written without an exponent, so that it can be rounded as text. */
function plain(value: string | number): string {
  const text = String(value);
  if (typeof value !== 'number' || PLAIN_NUMBER.test(text) || !(Math.abs(value) < 1e21))
    return text;
  return value.toFixed(20);
}

/**
 * At most two decimals, half away from zero, the whole part grouped in threes. Trailing zeros
 * are dropped from an exact value only: a rounded one keeps its two decimals, so that it does
 * not read as an exact whole number.
 */
export function formatNumber(value: string | number): string {
  const found = decimal(plain(value));
  if (!found) return String(value);
  let { units, scale } = found;
  let rounded = false;
  if (scale > DECIMALS) {
    const cut = 10n ** BigInt(scale - DECIMALS);
    const size = units < 0n ? -units : units;
    const kept = (size + cut / 2n) / cut;
    rounded = size % cut !== 0n;
    units = units < 0n ? -kept : kept;
    scale = DECIMALS;
  }
  const [whole = '', fraction = ''] = text({ units, scale }).split('.');
  const shown = rounded ? fraction : fraction.replace(/0+$/, '');
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, ',');
  return shown ? `${grouped}.${shown}` : grouped;
}

/** Whether `formatNumber` shows less than the stored value holds. */
function isRounded(value: string | number): boolean {
  const found = decimal(plain(value));
  if (!found || found.scale <= DECIMALS) return false;
  return found.units % 10n ** BigInt(found.scale - DECIMALS) !== 0n;
}

const DATE_TYPES: readonly string[] = ['date', 'timestamp', 'timestamptz'];
const DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

/** A date or a time in the reader's language, in UTC; `null` when it is not one. */
function formatDate(value: string, language: Language) {
  const match = DATE.exec(value);
  if (!match) return null;
  const [, year, month, day, hour = '00', minute = '00', second = '00', fraction, zone] = match;
  const offset = /^([+-])(\d{2}):?(\d{2})?$/.exec(zone ?? '');
  const shift = offset
    ? (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3] ?? 0))
    : 0;
  const at = new Date(0);
  at.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  at.setUTCHours(Number(hour), Number(minute) - shift, Number(second));
  const timed = at.getUTCHours() !== 0 || at.getUTCMinutes() !== 0;
  const shown = new Intl.DateTimeFormat(language === 'th' ? 'th-TH' : 'en-GB', {
    dateStyle: 'medium',
    ...(timed ? { timeStyle: 'short' } : {}),
    timeZone: 'UTC',
  }).format(at);
  const cut = Number(second) !== 0 || Number(fraction ?? 0) !== 0;
  return { text: shown, ...(cut ? { full: value } : {}) };
}

const MONTH_COLUMN = /month|เดือน/i;

export interface Shown {
  text: string;
  /** The stored value, when `text` shows less than it. */
  full?: string;
}

/**
 * How the values of one column read. The whole column is looked at, so that months read as
 * months. A value that is `null` gives `null`.
 */
export function formatter(column: Column, values: Value[], language: Language) {
  const present = values.filter((value) => value !== null);
  // One lone date on the first of a month may be a day: it takes the column's name to say month.
  const series = new Set(present).size > 1 || MONTH_COLUMN.test(column.name);
  const months = series ? monthLabels(present, column, language) : null;
  const byMonth = new Map(present.map((value, at) => [value, months?.[at]]));
  return (value: Value): Shown | null => {
    if (value === null) return null;
    if (isNumeric(column.type) && !NAMING_COLUMN.test(column.name) && typeof value !== 'boolean') {
      return {
        text: formatNumber(value),
        ...(isRounded(value) ? { full: String(value) } : {}),
      };
    }
    if (DATE_TYPES.includes(column.type)) {
      const month = byMonth.get(value);
      if (month) return { text: month };
      return formatDate(String(value), language) ?? { text: String(value) };
    }
    return { text: String(value) };
  };
}

/** An exact decimal: `units` divided by ten to the power of `scale`. */
interface Decimal {
  units: bigint;
  scale: number;
}

function decimal(value: Value): Decimal | null {
  const match = PLAIN_NUMBER.exec(String(value));
  if (!match) return null;
  const [, sign = '', whole = '', fraction = '.'] = match;
  return { units: BigInt(`${sign}${whole}${fraction.slice(1)}`), scale: fraction.slice(1).length };
}

function text({ units, scale }: Decimal): string {
  const digits = String(units < 0n ? -units : units).padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  return `${units < 0n ? '-' : ''}${whole}${scale ? `.${digits.slice(-scale)}` : ''}`;
}

/**
 * The exact difference of two values and, when the base is not zero, the change in percent to
 * one decimal. `null` when either is missing or not a plain number.
 */
export function compare(current: Value, base: Value) {
  const [a, b] = [decimal(current), decimal(base)];
  if (!a || !b) return null;
  const scale = Math.max(a.scale, b.scale);
  const left = a.units * 10n ** BigInt(scale - a.scale);
  const right = b.units * 10n ** BigInt(scale - b.scale);
  const units = left - right;
  let percent: string | null = null;
  if (right !== 0n) {
    const size = right < 0n ? -right : right;
    const scaled = (units < 0n ? -units : units) * 1000n;
    const tenths = (scaled + size / 2n) / size;
    percent = text({ units: units < 0n ? -tenths : tenths, scale: 1 });
  }
  return {
    difference: text({ units, scale }),
    percent,
    direction: units > 0n ? ('up' as const) : units < 0n ? ('down' as const) : ('same' as const),
  };
}
