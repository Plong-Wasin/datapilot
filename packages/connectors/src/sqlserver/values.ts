import { createRequire } from 'node:module';
import sql from 'mssql';
import type { LogicalType, Value } from '../types.ts';

/*
 * The driver reads `decimal` and `money` into floating point numbers, which loses digits. The
 * patch below decodes those from the bytes the server sent, for this process's one copy of the
 * driver's parser. It is needed because SQL is never rewritten to cast them.
 */
interface Parsed {
  value: unknown;
  offset: number;
}
type ReadValue = (
  buffer: Buffer,
  offset: number,
  metadata: { type: { name: string }; scale?: number },
  options: unknown,
) => Parsed;

const fromMssql = createRequire(createRequire(import.meta.url).resolve('mssql'));
const parser = fromMssql('tedious/lib/value-parser') as { readValue: ReadValue };
const readValue = parser.readValue;

function scaled(units: bigint, scale: number): string {
  const digits = (units < 0n ? -units : units).toString().padStart(scale + 1, '0');
  const point = digits.length - scale;
  const fraction = scale > 0 ? `.${digits.slice(point)}` : '';
  return `${units < 0n ? '-' : ''}${digits.slice(0, point)}${fraction}`;
}

/** A sign byte, then the magnitude, least significant byte first. */
function decimal(bytes: Buffer, scale: number): string {
  let magnitude = 0n;
  for (let i = bytes.length - 1; i > 0; i--) magnitude = (magnitude << 8n) | BigInt(bytes[i] ?? 0);
  return scaled(bytes[0] === 1 ? magnitude : -magnitude, scale);
}

/** `money` is two 32-bit halves, high first; `smallmoney` is one. */
function money(bytes: Buffer): string {
  const units =
    bytes.length === 4
      ? BigInt(bytes.readInt32LE(0))
      : (BigInt(bytes.readInt32LE(0)) << 32n) | BigInt(bytes.readUInt32LE(4));
  return scaled(units, 4);
}

parser.readValue = (buffer, offset, metadata, options) => {
  const result = readValue(buffer, offset, metadata, options);
  if (result.value === null) return result;
  const bytes = buffer.subarray(offset, result.offset);
  switch (metadata.type.name) {
    case 'DecimalN':
    case 'NumericN':
      return { ...result, value: decimal(bytes.subarray(1), metadata.scale ?? 0) };
    case 'MoneyN':
      return { ...result, value: money(bytes.subarray(1)) };
    case 'Money':
    case 'SmallMoney':
      return { ...result, value: money(bytes) };
    case 'Variant': {
      // Length (4 bytes), base type, property length, properties, value.
      const base = bytes[4];
      const data = bytes.subarray(6 + (bytes[5] ?? 0));
      if (base === 0x6a || base === 0x6c) {
        return { ...result, value: decimal(data, bytes[7] ?? 0) };
      }
      if (base === 0x3c || base === 0x7a) return { ...result, value: money(data) };
      return result;
    }
    default:
      return result;
  }
};

const TYPES = new Map<unknown, LogicalType>([
  [sql.Bit, 'boolean'],
  [sql.TinyInt, 'integer'],
  [sql.SmallInt, 'integer'],
  [sql.Int, 'integer'],
  [sql.BigInt, 'bigint'],
  [sql.Decimal, 'decimal'],
  [sql.Numeric, 'decimal'],
  [sql.Money, 'decimal'],
  [sql.SmallMoney, 'decimal'],
  [sql.Real, 'float'],
  [sql.Float, 'float'],
  [sql.Char, 'string'],
  [sql.NChar, 'string'],
  [sql.VarChar, 'string'],
  [sql.NVarChar, 'string'],
  [sql.Text, 'string'],
  [sql.NText, 'string'],
  [sql.Xml, 'string'],
  [sql.Date, 'date'],
  [sql.Time, 'time'],
  [sql.DateTime, 'timestamp'],
  [sql.DateTime2, 'timestamp'],
  [sql.SmallDateTime, 'timestamp'],
  [sql.DateTimeOffset, 'timestamptz'],
  [sql.UniqueIdentifier, 'uuid'],
  [sql.Binary, 'binary'],
  [sql.VarBinary, 'binary'],
  [sql.Image, 'binary'],
]);

export const logicalType = (type: unknown): LogicalType => TYPES.get(type) ?? 'other';

/** `datetime2` keeps 100 ns steps, which a `Date` cannot; the driver sends the rest beside it. */
function moment(date: Date & { nanosecondsDelta?: number }): string {
  const ticks = date.getUTCMilliseconds() * 10_000 + Math.round((date.nanosecondsDelta ?? 0) * 1e7);
  const fraction = String(ticks).padStart(7, '0').replace(/0+$/, '');
  return `${date.toISOString().slice(0, 19)}${fraction && `.${fraction}`}`;
}

export function normalise(value: unknown, type: LogicalType): Value {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const text = moment(value);
    if (type === 'date') return text.slice(0, 10);
    if (type === 'time') return text.slice(11);
    return type === 'timestamptz' ? `${text}+00:00` : text;
  }
  if (Buffer.isBuffer(value)) return value.toString('base64');
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return value.toString();
  return JSON.stringify(value);
}
