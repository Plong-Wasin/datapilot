import { expect, test } from 'bun:test';
import { compare, formatNumber, formatter, type Value } from './format';

const read = (value: Value, type: string, name = 'total', timeZone = 'UTC') =>
  formatter({ name, type }, [value], 'en', timeZone)(value);

test('at most two decimals, trailing zeros dropped, thousands grouped', () => {
  expect(formatNumber('114085.0000')).toBe('114,085');
  expect(formatNumber('1234.5000')).toBe('1,234.5');
  expect(formatNumber('-0.125')).toBe('-0.13');
  expect(formatNumber(0.1 + 0.2)).toBe('0.30');
  expect(formatNumber(1e-7)).toBe('0.0000001');
});

test('a rounded value never reads as an exact whole number, and keeps the stored one', () => {
  expect(read('2.999', 'decimal')).toEqual({ text: '3.00', full: '2.999' });
  // Two decimals would call it zero.
  expect(read('-0.001', 'decimal')).toEqual({ text: '-0.001' });
  expect(read('0.004267', 'decimal')).toEqual({ text: '0.0043', full: '0.004267' });
  expect(read('0.00', 'decimal')).toEqual({ text: '0' });
  expect(read('114085.0000', 'decimal')).toEqual({ text: '114,085' });
  expect(read('123456789012345678.901234567890', 'decimal')).toEqual({
    text: '123,456,789,012,345,678.90',
    full: '123456789012345678.901234567890',
  });
});

test('a big integer shows every digit, and a naming number is not grouped', () => {
  const integer = '-9223372036854775807123';
  expect(read(integer, 'bigint')?.text).toBe('-9,223,372,036,854,775,807,123');
  expect(read(integer, 'bigint', 'order_id')?.text).toBe(integer);
  expect(read(2026, 'integer', 'year')?.text).toBe('2026');
  expect(read('8450', 'decimal', 'sales_last_year')?.text).toBe('8,450');
  expect(read(2569, 'integer', 'ปี')?.text).toBe('2569');
  // Money whose alias happens to end like a year.
  expect(read('12345678.901234', 'decimal', 'revenue_this_year')?.text).toBe('12,345,678.90');
  expect(read(1234567, 'bigint', 'ยอด_ปี')?.text).toBe('1,234,567');
});

test('dates read in the language, and a first-of-month column as months', () => {
  const column = { name: 'month', type: 'date' };
  const months = ['2026-07-01', null, '2026-08-01'];
  expect(formatter(column, months, 'en', 'UTC')('2026-07-01')?.text).toBe('Jul 2026');
  expect(formatter(column, months, 'th', 'UTC')('2026-07-01')?.text).toBe('ก.ค. 2569');
  const days = ['2026-07-01', '2026-07-14'];
  expect(formatter(column, days, 'en', 'UTC')('2026-07-01')?.text).toBe('1 Jul 2026');
  expect(formatter(column, days, 'th', 'UTC')('2026-07-14')?.text).toBe('14 ก.ค. 2569');
  expect(read('2026-07-14 09:30:12+07', 'timestamptz')).toEqual({
    text: '14 Jul 2026, 02:30',
    full: '2026-07-14 09:30:12+07',
  });
  // A lone first of a month is a day, unless the column says it is a month.
  expect(read('2024-03-01', 'date', 'placed')?.text).toBe('1 Mar 2024');
  expect(read('2024-03-01', 'date', 'month')?.text).toBe('Mar 2024');
  expect(read('infinity', 'date')?.text).toBe('infinity');
});

test('a difference is exact, and a percent needs a base', () => {
  expect(compare('100000000000000000000.03', '100000000000000000000.01')).toMatchObject({
    difference: '0.02',
    direction: 'up',
  });
  expect(compare(90, 120)).toEqual({ difference: '-30', percent: '-25.0', direction: 'down' });
  expect(compare('5', '0')).toEqual({ difference: '5', percent: null, direction: 'up' });
  expect(compare(null, 1)).toBeNull();
});

test('a time with a zone reads on the clock of the workspace', () => {
  const shown = (value: string) => read(value, 'timestamptz', 'at', 'Asia/Bangkok')?.text;
  expect(shown('2026-12-31T20:00:00+00:00')).toBe('1 Jan 2027, 03:00');
  // Midnight there is the start of a day, not a time of day.
  expect(shown('2026-12-31T17:00:00+00:00')).toBe('1 Jan 2027');
  const summer = '2026-07-01T12:00:00+00:00';
  expect(read(summer, 'timestamptz', 'at', 'America/New_York')?.text).toBe('1 Jul 2026, 08:00');
});

test('a month series that starts at midnight there reads as months', () => {
  const column = { name: 'month', type: 'timestamptz' };
  const months = ['2026-11-30T17:00:00+00:00', '2026-12-31T17:00:00+00:00'];
  const show = formatter(column, months, 'en', 'Asia/Bangkok');
  expect(months.map((month) => show(month)?.text)).toEqual(['Dec 2026', 'Jan 2027']);
});

test('a time without a zone and a date are never shifted', () => {
  for (const timeZone of ['Pacific/Auckland', 'America/New_York']) {
    expect(read('2026-12-31T20:00:00', 'timestamp', 'at', timeZone)?.text).toBe(
      '31 Dec 2026, 20:00',
    );
    expect(read('2026-12-31', 'date', 'day', timeZone)?.text).toBe('31 Dec 2026');
    const column = { name: 'month', type: 'date' };
    expect(formatter(column, ['2027-01-01'], 'en', timeZone)('2027-01-01')?.text).toBe('Jan 2027');
  }
});

test('a month written as text reads as a month, when its column says month', () => {
  const values = ['2026-01', null, '2026-12'];
  const show = (name: string, stored: (string | null)[] = values) =>
    formatter({ name, type: 'string' }, stored, 'th', 'Asia/Bangkok')(stored[0] ?? null)?.text;
  expect(show('month')).toBe('ม.ค. 2569');
  // A code can look the same, and a thirteenth month is not one.
  expect(show('batch_no')).toBe('2026-01');
  expect(show('month', ['2026-01', '2026-13'])).toBe('2026-01');
});
