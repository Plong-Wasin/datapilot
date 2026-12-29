import { expect, test } from 'bun:test';
import { axis, labelIndexes, monthLabels, position } from './axis';

test('ticks are round and cover the values', () => {
  expect(axis([3120, 4655], { zero: true }).ticks).toEqual([0, 2000, 4000, 6000]);
  expect(axis([3120, 4655], { zero: false }).ticks).toEqual([3000, 3500, 4000, 4500, 5000]);
  expect(axis([-30, 70], { zero: true }).ticks).toEqual([-50, -25, 0, 25, 50, 75]);
  expect(axis([-8, -2], { zero: true }).max).toBe(0);
});

test('equal values still give a scale around them', () => {
  for (const zero of [true, false]) {
    for (const value of [0, 5, -5, 1e20]) {
      const scale = axis([value], { zero });
      expect(scale.max).toBeGreaterThan(scale.min);
      expect(scale.min).toBeLessThanOrEqual(value);
      expect(scale.max).toBeGreaterThanOrEqual(value);
    }
  }
});

test('a position is measured from the top of the drawn scale', () => {
  const scale = axis([0, 100], { zero: true });
  expect([position(100, scale), position(25, scale), position(0, scale)]).toEqual([0, 0.75, 1]);
});

test('as many x labels as fit, never overlapping or past the edge', () => {
  expect(labelIndexes(6, 600, 60)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(labelIndexes(1, 300, 60)).toEqual([0]);
  // The last month is named even when the step would skip it.
  expect(labelIndexes(6, 300, 64)).toEqual([0, 2, 5]);
  for (const [count, width, label] of [
    [24, 320, 64],
    [1000, 700, 80],
    [7, 200, 90],
  ] as const) {
    const shown = labelIndexes(count, width, label);
    const step = width / (count - 1);
    // Left and right edge of each label: the first starts, the last point ends, others centre.
    const boxes = shown.map((at) => {
      const x = at * step;
      return at === 0
        ? [0, label]
        : at === count - 1
          ? [width - label, width]
          : [x - label / 2, x + label / 2];
    });
    for (const [index, box] of boxes.entries()) {
      expect(box[0]).toBeGreaterThanOrEqual(0);
      expect(box[1]).toBeLessThanOrEqual(width);
      if (index) expect(box[0]).toBeGreaterThanOrEqual(boxes[index - 1]?.[1] ?? 0);
    }
  }
});

test('a month series reads as months in the reader language', () => {
  const column = { name: 'month', type: 'date' };
  expect(monthLabels(['2026-07-01', '2026-08-01'], column, 'en')).toEqual(['Jul 2026', 'Aug 2026']);
  expect(monthLabels(['2026-07-01T00:00:00.000Z'], column, 'th')).toEqual(['ก.ค. 2569']);
  expect(monthLabels(['2026-07-01', '2026-07-02'], column, 'en')).toBeNull();
  expect(monthLabels(['2026-07-01'], { name: 'month', type: 'string' }, 'en')).toBeNull();
});
