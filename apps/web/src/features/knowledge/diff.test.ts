import { describe, expect, test } from 'bun:test';
import { difference } from './diff';

const show = (before: string, after: string) =>
  difference(before, after)
    .map((part) =>
      part.kind === 'same'
        ? part.text
        : part.kind === 'added'
          ? `[+${part.text}]`
          : `[-${part.text}]`,
    )
    .join('');

describe('the difference between two wordings', () => {
  test('marks the words that changed and keeps the rest', () => {
    expect(show('Sales before tax', 'Sales after tax')).toBe('Sales [-before][+after] tax');
  });

  test('finds words inside Thai text, which has no spaces', () => {
    expect(show('ยอดขายก่อนภาษี', 'ยอดขายหลังภาษี')).toBe('ยอดขาย[-ก่อน][+หลัง]ภาษี');
  });

  test('of equal texts has nothing marked, and of a new text everything', () => {
    expect(show('Same', 'Same')).toBe('Same');
    expect(show('', 'New words')).toBe('[+New words]');
    expect(show('Old words', '')).toBe('[-Old words]');
  });

  test('of very long texts is still made', () => {
    const long = 'word '.repeat(4000);
    expect(show(long, `${long}end`)).toContain('[+end]');
  });
});
