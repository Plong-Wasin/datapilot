// Every component and state on one page, for the screenshots of `shots.flow.ts`.
import './shots.css';
import { createRoot } from 'react-dom/client';
import { I18nProvider, type Language } from '../../../i18n';
import { ApiError } from '../../../lib/api';
import { Answer, type AnswerProps } from '../answer';
import { BRANCHES, EMPTY, MANY, ONE, PROGRAM, SALES } from '../fixtures';
import type { ResultData } from '../results';

const SIGNED: ResultData = {
  columns: [
    { name: 'month', type: 'date' },
    { name: 'profit', type: 'decimal' },
  ],
  rows: ['125000.50', '-48000.00', '62000.00', null, '-15000.25', null, '98000.00'].map(
    (value, at) => [`2026-${String(at + 1).padStart(2, '0')}-01`, value],
  ),
  truncated: false,
};

const RESULTS: Record<string, ResultData> = {
  signed: SIGNED,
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
  'mixed-signs': {
    program:
      'root = Stack([a, b, c, d])\na = Chart("bar", "signed", "month", ["profit"])\nb = Chart("line", "signed", "month", ["profit"])\nc = Chart("area", "signed", "month", ["profit"])\nd = Chart("pie", "signed", "month", ["profit"])',
  },
  labelled: {
    program:
      'root = Stack([a, b, c, d])\na = MetricCard("ยอดขายสุทธิ เดือนล่าสุด", "sales", "net_sales", 5, "บาท")\nb = Chart("line", "sales", "month", ["net_sales", "orders"], null, ["เดือน", "ยอดขายสุทธิ (บาท)", "คำสั่งซื้อ"])\nc = DataTable("sales", null, null, ["เดือน", "ยอดขายสุทธิ (บาท)", "คำสั่งซื้อ"])\nd = Chart("bar", "branches", "สาขา", ["ยอดขาย"], null, ["สาขา", "ยอดขาย (บาท)"])',
  },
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
        loadKnowledge={async () => ({
          title: 'ยอดขายสุทธิ: ยอดขายหลังหักส่วนลดและคืนเงิน',
          approvedAt: '2026-07-01T03:00:00.000Z',
          current: false,
        })}
      />
    </main>
  </I18nProvider>,
);
