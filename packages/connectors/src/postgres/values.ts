import type { LogicalType, Value } from '../types.ts';

const TYPES: Record<number, LogicalType> = {
  16: 'boolean',
  17: 'binary',
  18: 'string',
  19: 'string',
  20: 'bigint',
  21: 'integer',
  23: 'integer',
  25: 'string',
  26: 'integer',
  114: 'json',
  142: 'string',
  700: 'float',
  701: 'float',
  1042: 'string',
  1043: 'string',
  1082: 'date',
  1083: 'time',
  1114: 'timestamp',
  1184: 'timestamptz',
  1266: 'time',
  1700: 'decimal',
  2950: 'uuid',
  3802: 'json',
};

export const logicalType = (oid: number): LogicalType => TYPES[oid] ?? 'other';

/** Turns PostgreSQL's text form into the normalised value. The session uses ISO dates in UTC. */
export function normalise(text: string | null, type: LogicalType): Value {
  if (text === null) return null;
  switch (type) {
    case 'boolean':
      return text === 't';
    case 'integer':
      return Number(text);
    case 'float':
      // NaN and the infinities have no JSON number.
      return Number.isFinite(Number(text)) ? Number(text) : text;
    case 'binary':
      return Buffer.from(text.slice(2), 'hex').toString('base64');
    case 'timestamp':
      return text.replace(' ', 'T');
    case 'timestamptz':
      return text.replace(' ', 'T').replace(/\+00(?=$| BC$)/, '+00:00');
    default:
      return text;
  }
}
