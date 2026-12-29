import '../../test/dom';
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { I18nProvider } from '../../i18n';
import { en } from '../../i18n/en';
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
    const loadKnowledge = async () => ({ title: 'Net sales', approvedAt: null, current: true });
    const { container } = show(PROGRAM, { loadKnowledge });
    await settled();
    expect(await screen.findByText('Net sales')).toBeTruthy();
    expect(screen.getByText('1,933,002.1', { selector: 'p' })).toBeTruthy();
    expect(screen.getByText('Up 865')).toBeTruthy();
    expect(screen.getByText('(22.8%)')).toBeTruthy();
    expect(container.querySelectorAll('[role="slider"], svg[role="img"]')).toHaveLength(3);
    expect(container.querySelector('pre')?.textContent).toBe(SALES.sql as string);
    expect(container.querySelector('pre')?.className).toContain('whitespace-pre-wrap');
    expect(screen.getByRole('button', { name: t.copySql })).toBeTruthy();
    // One mark covers every word the model wrote.
    expect(screen.getAllByText(t.written)).toHaveLength(1);
    expect(screen.queryByText(t.fallback)).toBeNull();
  });

  test('empty: says there are no rows', async () => {
    show(every('empty', 'month', 'net_sales'));
    await settled();
    // The table is left to the charts of the same result.
    expect(screen.getAllByText(t.noRows)).toHaveLength(4);
  });

  test('one row: charts and table draw it', async () => {
    const { container } = show(every('one', 'month', 'net_sales'));
    await settled();
    expect(container.querySelectorAll('[role="slider"], svg[role="img"]')).toHaveLength(2);
    expect(container.querySelector('polyline[stroke-width="8"]')).toBeTruthy();
    expect(screen.getAllByText('1,204,350.5').length).toBeGreaterThan(2);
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
    // Once in each chart and once in each chart's table: the table itself is not drawn again.
    expect(screen.getAllByText(LONG_THAI)).toHaveLength(4);
  });

  test('expired: one notice for the whole answer, with ask again', async () => {
    const onRunAgain = mock();
    show(
      'root = Stack([a, b])\na = DataTable("expired")\nb = InsightCard("Finding", "It rose.", ["expired"])',
      { onRunAgain },
    );
    await settled();
    expect(screen.getAllByText(t.expired)).toHaveLength(1);
    expect(screen.queryByText('It rose.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: t.askAgain }));
    expect(onRunAgain).toHaveBeenCalledTimes(1);
  });

  test('forbidden: says so at each place, with nothing to run again', async () => {
    show(
      'root = Stack([a, b])\na = DataTable("forbidden")\nb = InsightCard("Finding", "It rose.", ["forbidden"])',
      { onRunAgain: mock() },
    );
    await settled();
    expect(screen.getAllByText(t.forbidden)).toHaveLength(2);
    expect(screen.queryByText('It rose.')).toBeNull();
    expect(screen.queryByRole('button', { name: t.askAgain })).toBeNull();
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

describe('what the program names', () => {
  const headers = (table: Element) =>
    [...table.querySelectorAll('th')].map((each) => each.textContent);

  test('column labels head the table and name the chart, without its kind', async () => {
    const { container } = show(
      'root = Stack([a, b])\na = Chart("line", "sales", "month", ["net_sales"], null, ["Month", "Net sales"])\nb = DataTable("branches", ["สาขา"], null, ["Branch"])',
    );
    await settled();
    expect(container.querySelector('figcaption')?.textContent).toBe('Net sales by Month');
    expect([...container.querySelectorAll('table')].map(headers)).toEqual([
      ['Month', 'Net sales'],
      ['Branch'],
    ]);
  });

  test('a table of a charted result is not drawn twice, and its columns move to the chart', async () => {
    const { container } = show(
      'root = Stack([a, b])\na = DataTable("sales", ["month", "orders"], null, ["Month", "Orders"])\nb = Chart("bar", "sales", "month", ["net_sales"])',
    );
    await settled();
    const tables = container.querySelectorAll('table');
    expect(tables).toHaveLength(1);
    expect(tables[0]?.closest('details')).toBeTruthy();
    expect(headers(tables[0] as Element)).toEqual(['Month', 'Orders', 'net_sales']);
    // The label is the model's; the database's name stays within reach.
    expect(tables[0]?.querySelector('th')?.title).toBe('month');
  });

  test('two columns of one name are both shown: the table stays beside the chart', async () => {
    const result: ResultData = {
      columns: ['month', 'sum', 'sum'].map((name) => ({ name, type: 'bigint' })),
      rows: [[1, 10, 999]],
      truncated: false,
    };
    const { container } = show(
      'root = Stack([a, b])\na = DataTable("r")\nb = Chart("bar", "r", "month", ["sum"])',
      { loadResult: async () => result },
    );
    await settled();
    expect(container.textContent).toContain('999');
  });

  test('a unit is shown only when the program names one, and a rounded value keeps the rest', async () => {
    const result: ResultData = {
      columns: [{ name: 'average', type: 'decimal' }],
      rows: [['12.3456']],
      truncated: false,
    };
    show(
      'root = Stack([a, b])\na = MetricCard("A", "r", "average", 0, "THB")\nb = MetricCard("B", "r", "average", 0)',
      {
        loadResult: async () => result,
      },
    );
    await settled();
    expect(screen.getAllByTitle('12.3456').map((each) => each.parentElement?.textContent)).toEqual([
      '12.35 THB',
      '12.35',
    ]);
  });

  test('no word of the model, no mark', async () => {
    show('root = Stack([a])\na = DataTable("sales")');
    await settled();
    expect(screen.queryByText(t.written)).toBeNull();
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

describe('the card of a definition', () => {
  const program = 'root = Stack([used])\nused = KnowledgeCard("version-1")';
  const approvedAt = '2026-07-01T20:00:00.000Z';

  test('names the version cited, since when it was approved, in the answer zone', async () => {
    const asked: string[] = [];
    show(program, {
      timeZone: 'Asia/Bangkok',
      loadKnowledge: async (id) => {
        asked.push(id);
        return { title: 'Net sales', approvedAt, current: true };
      },
    });
    expect(await screen.findByText('Net sales')).toBeTruthy();
    expect(screen.getByText('Approved Jul 2, 2026')).toBeTruthy();
    expect(screen.queryByText(t.knowledgeChanged)).toBeNull();
    expect(asked).toEqual(['version-1']);
  });

  test('says when the definition has changed since', async () => {
    show(program, {
      loadKnowledge: async () => ({ title: 'Net sales', approvedAt, current: false }),
    });
    expect(await screen.findByText(t.knowledgeChanged)).toBeTruthy();
  });

  test('says why answers do not use it now', async () => {
    show(program, {
      loadKnowledge: async () => ({
        title: 'Net sales',
        approvedAt,
        current: false,
        notUsed: { reason: 'column_removed', column: 'shop.orders.total' },
      }),
    });
    expect(
      await screen.findByText(
        en.knowledge.notUsed.column_removed.replace('{column}', 'shop.orders.total'),
      ),
    ).toBeTruthy();
    expect(screen.queryByText(t.knowledgeChanged)).toBeNull();
  });

  test('says when the reader cannot see it', async () => {
    show(program, {
      loadKnowledge: async () => {
        throw new ApiError(404, 'NOT_FOUND');
      },
    });
    expect(await screen.findByText(t.knowledgeMissing)).toBeTruthy();
  });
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
