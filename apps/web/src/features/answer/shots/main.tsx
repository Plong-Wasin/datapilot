// Every component and state on one page, for the screenshots of `shots.flow.ts`.
import './shots.css';
import { createRoot } from 'react-dom/client';
import { I18nProvider, type Language } from '../../../i18n';
import { ApiError } from '../../../lib/api';
import { Answer, type AnswerProps } from '../answer';
import { BRANCHES, EMPTY, MANY, ONE, PROGRAM, SALES } from '../fixtures';
import type { ResultData } from '../results';

const RESULTS: Record<string, ResultData> = {
  sales: SALES,
  branches: BRANCHES,
  empty: EMPTY,
  one: ONE,
  many: MANY,
};

const load = async (id: string) => {
  const found = RESULTS[id];
  if (!found) throw new ApiError(id === 'forbidden' ? 403 : 404, 'NOT_FOUND');
  return found;
};

const states: Record<string, Partial<AnswerProps>> = {
  components: { program: PROGRAM },
  empty: {
    program:
      'root = Stack([a, b, c])\na = DataTable("empty", null, "Table")\nb = Chart("line", "empty", "month", ["orders"])\nc = MetricCard("Metric", "empty", "orders", 0)',
  },
  'one-row-truncated': {
    program:
      'root = Stack([a, b, c])\na = Chart("line", "one", "month", ["orders"])\nb = Chart("bar", "one", "month", ["net_sales", "orders"])\nc = DataTable("many")',
  },
  unavailable: {
    program: 'root = Stack([a, b])\na = DataTable("expired")\nb = DataTable("forbidden")',
  },
  fallback: {
    program: 'root = Broken(',
    text: 'ยอดขายรวม **เดือนธันวาคม** อยู่ในตารางด้านล่าง',
    resultIds: ['sales'],
  },
  streaming: { program: 'root = Stack([a, b])\na = Text("กำลังสรุปยอดขาย")\n', streaming: true },
};

const query = new URLSearchParams(location.search);
document.documentElement.classList.toggle('dark', query.get('theme') === 'dark');

createRoot(document.getElementById('root') as HTMLElement).render(
  <I18nProvider initial={(query.get('language') ?? 'en') as Language}>
    <main className="mx-auto max-w-3xl p-4">
      <Answer
        program={null}
        text=""
        resultIds={[]}
        {...states[query.get('state') ?? 'components']}
        loadResult={load}
        onRunAgain={() => {}}
        knowledge={new Map([['net-sales', 'ยอดขายสุทธิ: ยอดขายหลังหักส่วนลดและคืนเงิน']])}
      />
    </main>
  </I18nProvider>,
);
