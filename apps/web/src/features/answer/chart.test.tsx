import '../../test/dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { I18nProvider } from '../../i18n';
import { cleanup, fireEvent, render, screen } from '../../test/dom';
import { Chart } from './chart';
import { MESSAGES } from './messages';
import type { ResultData } from './results';

const t = MESSAGES.en;
afterEach(cleanup);

const months = (values: (number | null)[]): ResultData => ({
  columns: [
    { name: 'month', type: 'date' },
    { name: 'orders', type: 'integer' },
  ],
  rows: values.map((value, at) => [`2026-${String(at + 1).padStart(2, '0')}-01`, value]),
  truncated: false,
});

const draw = (kind: 'bar' | 'line' | 'area' | 'pie', data: ResultData) =>
  render(
    <I18nProvider initial="en">
      <Chart data={data} kind={kind} x="month" y={['orders']} />
    </I18nProvider>,
  ).container;

/** The value axis as the reader sees it: each label and how far down (or along) it stands. */
function drawnAxis(container: HTMLElement, side: 'top' | 'left') {
  return [...container.querySelectorAll<HTMLElement>('[data-tick]')].map((label) => ({
    value: Number(label.textContent?.replaceAll(',', '')),
    at: Number.parseFloat(label.style[side]),
  }));
}

/** The value a mark stands for, read against the labels alone. */
function read(ticks: { value: number; at: number }[], at: number) {
  const [first, last] = [ticks[0], ticks.at(-1)] as [(typeof ticks)[0], (typeof ticks)[0]];
  return first.value + ((at - first.at) / (last.at - first.at)) * (last.value - first.value);
}

const points = (container: HTMLElement) =>
  [...container.querySelectorAll('polyline')].flatMap((line) =>
    (line.getAttribute('points') ?? '')
      .split(' ')
      .map((pair) => (Number(pair.split(',')[1]) / 220) * 100),
  );

describe('marks agree with the labelled axis', () => {
  test.each(['line', 'area'] as const)('%s', (kind) => {
    const values = [3120, -450, 4655];
    const container = draw(kind, months(values));
    const ticks = drawnAxis(container, 'top');
    expect(ticks.length).toBeGreaterThan(2);
    for (const [index, at] of points(container).entries()) {
      expect(read(ticks, at)).toBeCloseTo(values[index] as number, 6);
    }
  });

  test('bar, from zero, with mixed signs', () => {
    const values = [3120, -450, 4655];
    const container = draw('bar', months(values));
    const ticks = drawnAxis(container, 'left');
    const bars = [...container.querySelectorAll<HTMLElement>('[data-bar]')];
    for (const [index, bar] of bars.entries()) {
      const value = values[index] as number;
      const start = Number.parseFloat(bar.style.left);
      const end = start + Number.parseFloat(bar.style.width);
      expect(read(ticks, value < 0 ? start : end)).toBeCloseTo(value, 6);
      expect(read(ticks, value < 0 ? end : start)).toBeCloseTo(0, 6);
    }
    expect(bars).toHaveLength(3);
  });
});

test('area and bar axes say 0; a line that starts above zero says so', () => {
  for (const kind of ['area', 'bar'] as const) {
    const container = draw(kind, months([3120, 4655]));
    expect(drawnAxis(container, kind === 'bar' ? 'left' : 'top')[0]?.value).toBe(0);
    expect(screen.queryByText(/not at zero/)).toBeNull();
    cleanup();
  }
  const container = draw('line', months([3120, 4655]));
  expect(drawnAxis(container, 'top')[0]?.value).toBe(3000);
  expect(screen.getByText('The scale starts at 3,000, not at zero.')).toBeTruthy();
  expect(container.querySelectorAll('line[data-grid]')).toHaveLength(5);
});

test('x labels are months, and more than the first and last', () => {
  draw('line', months([1, 2, 3, 4, 5, 6]));
  for (const month of ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun']) {
    expect(screen.getAllByText(`${month} 2026`).length).toBeGreaterThan(0);
  }
});

test('a point is read by keyboard focus, arrows, mouse and touch', () => {
  draw('line', months([10, null, 30]));
  const plot = screen.getByRole('slider');
  const says = () => plot.getAttribute('aria-valuetext');
  fireEvent.focus(plot);
  expect(says()).toBe('Jan 2026: 10');
  fireEvent.keyDown(plot, { key: 'ArrowRight' });
  expect(says()).toBe(`Feb 2026: ${t.noValue}`);
  fireEvent.keyDown(plot, { key: 'End' });
  expect(says()).toBe('Mar 2026: 30');
  expect(screen.getByTestId('readout').textContent).toBe('Mar 2026: 30');
  plot.getBoundingClientRect = () => ({ left: 0, width: 300 }) as DOMRect;
  fireEvent.pointerMove(plot, { clientX: 10, pointerType: 'mouse' });
  expect(says()).toBe('Jan 2026: 10');
  fireEvent.pointerDown(plot, { clientX: 290, pointerType: 'touch' });
  fireEvent.pointerLeave(plot, { pointerType: 'touch' });
  expect(says()).toBe('Mar 2026: 30');
});

test('a gap is said in words and a lone value is a dot', () => {
  const container = draw('line', months([10, null, 30, 40]));
  expect(screen.getByText('No value for Feb 2026, so the line has a gap.')).toBeTruthy();
  const dot = container.querySelector('polyline[stroke-width="8"]');
  expect(dot).toBeTruthy();
});

test('a pie of negative values becomes a table that says why', () => {
  const container = draw('pie', months([5, -2]));
  expect(screen.getByText(t.pieNegative)).toBeTruthy();
  expect(screen.getByRole('table')).toBeTruthy();
  expect(container.querySelector('circle')).toBeNull();
});

test('negative values are the named reason even when there are also too many rows', () => {
  draw('pie', months([1, 2, 3, 4, 5, 6, -7]));
  expect(screen.getByText(t.pieNegative)).toBeTruthy();
});

test('series far apart in size get a chart and an axis each; close ones share one', () => {
  const two = (orders: number): ResultData => ({
    columns: [
      { name: 'month', type: 'date' },
      { name: 'net_sales', type: 'decimal' },
      { name: 'orders', type: 'integer' },
    ],
    rows: [
      ['2026-01-01', '1200000', orders],
      ['2026-02-01', '1000000', orders],
    ],
    truncated: false,
  });
  for (const [orders, charts] of [
    [3000, 2],
    [60_000, 1],
  ] as const) {
    for (const kind of ['line', 'area', 'bar'] as const) {
      const { container } = render(
        <I18nProvider initial="en">
          <Chart data={two(orders)} kind={kind} x="month" y={['net_sales', 'orders']} />
        </I18nProvider>,
      );
      expect(container.querySelectorAll('[data-series]')).toHaveLength(charts === 2 ? 2 : 0);
      const axes = kind === 'bar' ? '[data-tick]:first-child' : '[role="slider"]';
      expect(container.querySelectorAll(axes)).toHaveLength(charts);
      cleanup();
    }
  }
});
