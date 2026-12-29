import { expect, test } from 'bun:test';
import { csvFile } from './csv.ts';

const text = (name: string) => ({ name, type: 'string' as const });
const BOM = '\uFEFF';

test('a file starts with a byte order mark, keeps Thai and ends every line with CRLF (D-5)', () => {
  const file = csvFile({ name: 'ยอดขาย', columns: [text('ร้าน')], rows: [['ไปรษณีย์']] });
  expect(file.content).toBe(`${BOM}ร้าน\r\nไปรษณีย์\r\n`);
  expect(file.filename).toBe('ยอดขาย.csv');
  expect(new TextEncoder().encode(file.content).slice(0, 3)).toEqual(
    new Uint8Array([0xef, 0xbb, 0xbf]),
  );
});

test('a text cell a spreadsheet would run as a formula gets an apostrophe (D-5)', () => {
  const cells = [
    '=1+1',
    '+66',
    '-cmd',
    '@SUM(A1)',
    '\ttab',
    '\rreturn',
    'a=b',
    "'=x",
    '＝1+1',
    '\n=1',
  ];
  const file = csvFile({ name: 'x', columns: [text('=head')], rows: cells.map((cell) => [cell]) });
  expect(file.content.slice(1).split('\r\n')).toEqual([
    "'=head",
    "'=1+1",
    "'+66",
    "'-cmd",
    "'@SUM(A1)",
    '"\'\ttab"',
    '"\'\rreturn"',
    'a=b',
    "'=x",
    "'＝1+1",
    '"\'\n=1"',
    '',
  ]);
});

test('quotes, commas and line breaks are quoted, null is empty and empty text is not (D-5)', () => {
  const file = csvFile({
    name: 'x',
    columns: [text('a'), text('b'), text('c')],
    rows: [
      ['say "hi"', 'one,two', 'first\nsecond'],
      [null, '', 'last\r\nline'],
    ],
  });
  expect(file.content.slice(1)).toBe(
    'a,b,c\r\n"say ""hi""","one,two","first\nsecond"\r\n,"","last\r\nline"\r\n',
  );
});

test('a cell is not split where a spreadsheet separates by semicolon or tab (D-5)', () => {
  const file = csvFile({ name: 'x', columns: [text('a')], rows: [['x;=HYPERLINK(1)'], ['a\tb']] });
  expect(file.content.split('\r\n').slice(1, 3)).toEqual(['"x;=HYPERLINK(1)"', '"a\tb"']);
});

test('numbers are written as stored, big decimals and negatives included (D-5)', () => {
  const file = csvFile({
    name: 'x',
    columns: [
      { name: 'total', type: 'decimal' },
      { name: 'id', type: 'bigint' },
      { name: 'rate', type: 'float' },
      { name: 'ok', type: 'boolean' },
    ],
    rows: [['-12345678901234567890.123456789000', '9223372036854775807', -0.5, false]],
  });
  expect(file.content.split('\r\n')[1]).toBe(
    '-12345678901234567890.123456789000,9223372036854775807,-0.5,false',
  );
});

test('a truncated result says in its name how many rows the file holds (D-5)', () => {
  const file = csvFile({
    name: 'orders',
    columns: [text('a')],
    rows: [['1'], ['2']],
    truncated: true,
  });
  expect(file.filename).toBe('orders-first-2-rows.csv');
});

test('a name cannot hold a path, a header break or run past a file system’s limit', () => {
  const file = csvFile({ name: '../a/b\\c:"d"\r\n*?<>|', columns: [], rows: [] });
  expect(file.filename).toBe('a b c d.csv');
  expect(csvFile({ name: ' ... ', columns: [], rows: [] }).filename).toBe('export.csv');
  expect(csvFile({ name: 'ก'.repeat(300), columns: [], rows: [] }).filename).toBe(
    `${'ก'.repeat(60)}.csv`,
  );
});
