import { expect, test } from 'bun:test';
import { compare, formatNumber, formatValue } from './format';

test('a 30-digit decimal and a big integer show every digit', () => {
  const decimal = '123456789012345678.901234567890';
  const integer = '-9223372036854775807123';
  expect(formatNumber(decimal)).toBe('123,456,789,012,345,678.901234567890');
  expect(formatValue(decimal, { name: 'total', type: 'decimal' })?.replaceAll(',', '')).toBe(
    decimal,
  );
  expect(formatValue(integer, { name: 'total', type: 'bigint' })).toBe(
    '-9,223,372,036,854,775,807,123',
  );
  expect(formatValue(integer, { name: 'order_id', type: 'bigint' })).toBe(integer);
  expect(formatValue(2026, { name: 'year', type: 'integer' })).toBe('2026');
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
