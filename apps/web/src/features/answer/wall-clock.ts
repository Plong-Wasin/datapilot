// What a clock and a calendar read, for a stored date or time. A value with a zone names an
// instant and is read in the given time zone. One without a zone is what was stored, whatever
// the time zone: nothing says which one it was written in.

const DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

export interface WallClock {
  /** Its UTC fields are the reading, so that it is formatted with `timeZone: 'UTC'`. */
  at: Date;
  /** Whether there are seconds, which are not shown. */
  seconds: boolean;
}

/** The UTC fields of the result hold these parts. */
function fields(year: number, month: number, day: number, hour: number, minute: number, s: number) {
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, day);
  at.setUTCHours(hour, minute, s);
  return at;
}

function inZone(instant: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const part = (type: string) => Number(parts.find((each) => each.type === type)?.value);
  return fields(
    part('year'),
    part('month'),
    part('day'),
    part('hour'),
    part('minute'),
    part('second'),
  );
}

/** `null` when the value is not a date or a time. */
export function wallClock(value: string, timeZone: string): WallClock | null {
  const match = DATE.exec(value);
  if (!match) return null;
  const [, year, month, day, hour = '0', minute = '0', second = '0', fraction, zone] = match;
  let at = fields(+(year ?? 0), +(month ?? 0), +(day ?? 0), +hour, +minute, +second);
  if (zone) {
    const offset = /^([+-])(\d{2}):?(\d{2})?$/.exec(zone);
    const shift = offset
      ? (offset[1] === '-' ? -1 : 1) * (Number(offset[2]) * 60 + Number(offset[3] ?? 0))
      : 0;
    at = inZone(new Date(at.getTime() - shift * 60_000), timeZone);
  }
  return { at, seconds: at.getUTCSeconds() !== 0 || Number(fraction ?? 0) !== 0 };
}
