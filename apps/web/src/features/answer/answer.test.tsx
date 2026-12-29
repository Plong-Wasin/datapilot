import '../../test/dom';
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { I18nProvider } from '../../i18n';
import { ApiError } from '../../lib/api';
import { cleanup, fireEvent, render, screen, waitFor } from '../../test/dom';
import { Answer, type AnswerProps } from './answer';
import { BRANCHES, EMPTY, LONG_THAI, MANY, ONE, PROGRAM, SALES } from './fixtures';
import { Markdown } from './markdown';
import { MESSAGES } from './messages';
import type { ResultData } from './results';
import { PAGE_SIZE } from './table';

const t = MESSAGES.en;
afterEach(cleanup);

const RESULTS: Record<string, ResultData> = {
  sales: SALES,
  branches: BRANCHES,
  empty: EMPTY,
  one: ONE,
  many: MANY,
};

const load = async (id: string) => {
  if (id === 'expired') throw new ApiError(404, 'NOT_FOUND');
  if (id === 'forbidden') throw new ApiError(403, 'FORBIDDEN');
  const found = RESULTS[id];
  if (!found) throw new ApiError(500, 'generic');
  return found;
};

function show(program: string | null, props: Partial<AnswerProps> = {}) {
  const view = (next: string | null, streaming?: boolean) => (
    <I18nProvider initial="en">
      <Answer
        program={next}
        text="Plain words"
        resultIds={[]}
        loadResult={load}
        streaming={streaming}
        {...props}
      />
    </I18nProvider>
  );
  const rendered = render(view(program, props.streaming));
  return { ...rendered, update: (next: string) => rendered.rerender(view(next, true)) };
}

const settled = () =>
  waitFor(() => expect(screen.queryAllByText(t.loading)).toHaveLength(0), { timeout: 5000 });

const every = (id: string, column: string, y: string) => `root = Stack([a, b, c, d, e])
a = DataTable("${id}")
b = Chart("bar", "${id}", "${column}", ["${y}"])
c = Chart("line", "${id}", "${column}", ["${y}"])
d = Chart("pie", "${id}", "${column}", ["${y}"])
e = MetricCard("Metric", "${id}", "${y}", 0)`;

describe('results of every shape', () => {
  test('every component draws', async () => {
    const { container } = show(PROGRAM, { knowledge: new Map([['net-sales', 'Net sales']]) });
    await settled();
    expect(screen.getByText('Net sales')).toBeTruthy();
    expect(screen.getByText('1,933,002.10', { selector: 'p' })).toBeTruthy();
    expect(screen.getByText('Up 865')).toBeTruthy();
    expect(screen.getByText('(22.8%)')).toBeTruthy();
    expect(container.querySelectorAll('[role="slider"], svg[role="img"]')).toHaveLength(3);
    expect(container.querySelector('pre')?.textContent).toBe(SALES.sql as string);
    expect(screen.queryByText(t.fallback)).toBeNull();
  });

  test('empty: says there are no rows', async () => {
    show(every('empty', 'month', 'net_sales'));
    await settled();
    expect(screen.getAllByText(t.noRows)).toHaveLength(5);
  });

  test('one row: charts and table draw it', async () => {
    const { container } = show(every('one', 'month', 'net_sales'));
    await settled();
    expect(container.querySelectorAll('[role="slider"], svg[role="img"]')).toHaveLength(2);
    expect(container.querySelector('polyline[stroke-width="8"]')).toBeTruthy();
    expect(screen.getAllByText('1,204,350.50').length).toBeGreaterThan(2);
  });

  test('1000 rows: paged, bars capped, pie shown as a table', async () => {
    const { container } = show(every('many', 'order_id', 'total'));
    await settled();
    expect(container.querySelector('tbody')?.querySelectorAll('tr')).toHaveLength(PAGE_SIZE);
    expect(screen.getByText('Showing the first 30 of 1000 rows.')).toBeTruthy();
    expect(screen.getByText(t.pieTooMany)).toBeTruthy();
    const next = screen.getAllByRole('button', { name: t.next })[0] as HTMLElement;
    fireEvent.click(next);
    expect(screen.getByText('21–40 of 1000 rows')).toBeTruthy();
  });

  test('truncated: says there are more rows', async () => {
    show('root = Stack([a])\na = DataTable("many")');
    await settled();
    expect(screen.getByText(t.truncated)).toBeTruthy();
  });

  test('null values: named for a screen reader and left out of the line', async () => {
    const { container } = show(
      'root = Stack([a, b, c])\na = DataTable("sales")\nb = Chart("line", "sales", "month", ["net_sales"])\nc = MetricCard("M", "sales", "net_sales", 2)',
    );
    await settled();
    expect(screen.getAllByText(t.noValue).length).toBeGreaterThanOrEqual(2);
    // Two stretches, one on each side of the missing month.
    expect(container.querySelectorAll('polyline')).toHaveLength(2);
  });

  test('long Thai labels: shown whole in bars, pie legend and table', async () => {
    show(
      'root = Stack([a, b, c])\na = Chart("bar", "branches", "สาขา", ["ยอดขาย"])\nb = Chart("pie", "branches", "สาขา", ["ยอดขาย"])\nc = DataTable("branches")',
    );
    await settled();
    // Once in each of the three, and once in each chart's table alternative.
    expect(screen.getAllByText(LONG_THAI)).toHaveLength(5);
  });

  test.each(['expired', 'forbidden'] as const)('%s: says so', async (id) => {
    const onRunAgain = mock();
    show(
      `root = Stack([a, b])\na = DataTable("${id}")\nb = InsightCard("Finding", "It rose.", ["${id}"])`,
      { onRunAgain },
    );
    await settled();
    expect(screen.getAllByText(t[id])).toHaveLength(2);
    expect(screen.queryByText('It rose.')).toBeNull();
    // Only an expired result can be had back by running the query again.
    const buttons = screen.queryAllByRole('button', { name: t.runAgain });
    expect(buttons).toHaveLength(id === 'expired' ? 2 : 0);
    if (!buttons[0]) return;
    fireEvent.click(buttons[0]);
    expect(onRunAgain).toHaveBeenCalledWith(id);
  });

  test('a failed load can be tried again', async () => {
    let calls = 0;
    show('root = Stack([a])\na = DataTable("sales")', {
      loadResult: async () => {
        calls += 1;
        if (calls === 1) throw new ApiError(0, 'network');
        return SALES;
      },
    });
    await settled();
    fireEvent.click(screen.getByRole('button', { name: t.retry }));
    await waitFor(() => expect(screen.getByRole('table')).toBeTruthy());
  });

  test('one fetch serves every component that names a result', async () => {
    const loadResult = mock(load);
    show(PROGRAM, { loadResult });
    await settled();
    expect(loadResult.mock.calls.map(([id]) => id).sort()).toEqual(['branches', 'sales']);
  });
});

describe('falling back and streaming', () => {
  test('a failed program shows the text and the table', async () => {
    show('root = Stack([Iframe("https://x.test")])', { resultIds: ['sales'] });
    await settled();
    expect(screen.getByText(t.fallback)).toBeTruthy();
    expect(screen.getByText('Plain words')).toBeTruthy();
    expect(screen.getByRole('table')).toBeTruthy();
  });

  test('a wrong argument in a line still streaming does not break the page', () => {
    const { container } = show(
      'root = Stack([a, b])\na = Chart("bar", "sales", "month", "net_sales")\nb = InsightCard("t", "x", "sales")\n',
      { streaming: true },
    );
    expect(container.querySelector('figure')).toBeNull();
  });

  test('every prefix of a valid program renders without an exception', async () => {
    const errors = mock();
    const original = console.error;
    console.error = errors;
    try {
      const view = show('', { streaming: true });
      for (let length = 1; length <= PROGRAM.length; length++) {
        view.update(PROGRAM.slice(0, length));
      }
      view.update(`${PROGRAM}\n`);
      await settled();
      expect(screen.queryByText(t.writing)).toBeNull();
      expect(screen.getByText(t.knowledgeMissing)).toBeTruthy();
    } finally {
      console.error = original;
    }
    // React reports a thrown render here; act() warnings are not failures.
    expect(errors.mock.calls.filter(([first]) => !String(first).includes('act('))).toEqual([]);
  }, 60_000);
});

test('Markdown with images, HTML and external links renders none of them', () => {
  const hostile = `# Title <img src="https://evil.test/a.png" onerror="x">
![secret](https://evil.test/?q=1) ![ref][e] [the report](https://evil.test/?d=2) [ref][e]
<https://evil.test/auto> <a href="https://evil.test">anchor</a> <iframe src=//evil.test></iframe>
<script>steal()</script><!-- hidden --> [![nested](https://evil.test/i)](https://evil.test/l)
<img src="https://evil.test/open

[e]: https://evil.test/def

- [item](javascript:alert(1)) **bold** \`<b>code</b>\``;
  const { container } = render(<Markdown text={hostile} />);
  expect(container.querySelectorAll('a, img, iframe, script, [href], [src], b')).toHaveLength(0);
  expect(container.innerHTML).not.toContain('evil.test');
  expect(container.textContent).toContain('the report');
  expect(container.textContent).toContain('anchor');
  expect(container.textContent).not.toContain('steal');
  // Code is shown as written, as text.
  expect(container.querySelector('code')?.textContent).toBe('<b>code</b>');
  expect(container.querySelector('strong')?.textContent).toBe('bold');
});
