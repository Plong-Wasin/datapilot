// A result as a CSV file that a spreadsheet opens safely (D-5).
import { NUMERIC_TYPES } from '@datapilot/answer-ui';
import type { ResultColumn, Value } from '@datapilot/connectors';

/** Excel reads a file as UTF-8, Thai included, only when it starts with this. */
const BOM = '\uFEFF';
/** A spreadsheet may run a cell that starts so as a formula. */
const FORMULA = /^[=+\-@＝＋－＠\t\r\n]/;
/** A spreadsheet can also separate by semicolon, by its region, or by tab. */
const QUOTED = /[",;\t\r\n]/;
const NAME_LENGTH = 60;

export type CsvFile = { filename: string; content: string };

function cell(value: Value, numeric: boolean): string {
  if (value === null) return '';
  let text = String(value);
  // Empty text is quoted, so that it reads apart from no value.
  if (text === '') return '""';
  // A numeric column holds the database's own numbers: written as stored.
  if (!numeric && typeof value === 'string' && FORMULA.test(text)) text = `'${text}`;
  return QUOTED.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function baseName(name: string): string {
  const safe = name
    .replace(/[\p{Cc}/\\:*?"<>|]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '');
  return [...safe].slice(0, NAME_LENGTH).join('').trim() || 'export';
}

export function csvFile(result: {
  name: string;
  columns: ResultColumn[];
  rows: Value[][];
  truncated?: boolean;
}): CsvFile {
  const numeric = result.columns.map((column) => NUMERIC_TYPES.includes(column.type));
  const lines = [
    result.columns.map((column) => cell(column.name, false)),
    ...result.rows.map((row) => row.map((value, at) => cell(value, numeric[at] ?? false))),
  ];
  const cut = result.truncated ? `-first-${result.rows.length}-rows` : '';
  return {
    filename: `${baseName(result.name)}${cut}.csv`,
    content: BOM + lines.map((line) => `${line.join(',')}\r\n`).join(''),
  };
}
