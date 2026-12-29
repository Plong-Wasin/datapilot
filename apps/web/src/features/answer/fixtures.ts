// Results and programs shared by the component tests and the screenshot gallery.
import type { ResultData } from './results';

export const LONG_THAI = 'สำนักงานไปรษณีย์จังหวัดนครศรีธรรมราช เขตบริการภาคใต้ตอนบนและพื้นที่เกาะทั้งหมด';

export const SALES: ResultData = {
  columns: [
    { name: 'month', type: 'date' },
    { name: 'net_sales', type: 'decimal' },
    { name: 'orders', type: 'bigint' },
  ],
  rows: [
    ['2026-07-01', '1204350.50', '3120'],
    ['2026-08-01', '1388010.25', '3544'],
    ['2026-09-01', null, '3301'],
    ['2026-10-01', '1622790.00', '4012'],
    ['2026-11-01', '1498120.75', '3790'],
    ['2026-12-01', '1933002.10', '4655'],
  ],
  truncated: false,
  sql: "SELECT date_trunc('month', o.created_at) AS month, sum(o.net) AS net_sales\nFROM public.orders AS o\nGROUP BY 1",
};

export const BRANCHES: ResultData = {
  columns: [
    { name: 'สาขา', type: 'string' },
    { name: 'ยอดขาย', type: 'decimal' },
  ],
  rows: [
    [LONG_THAI, '845200.00'],
    ['ไปรษณีย์หลักสี่', '612480.50'],
    ['ไปรษณีย์เชียงใหม่', '398000.00'],
    ['ไม่ระบุ', null],
  ],
  truncated: false,
};

export const ids = {
  sales: 'sales',
  branches: 'branches',
  empty: 'empty',
  one: 'one',
  many: 'many',
  expired: 'expired',
  forbidden: 'forbidden',
} as const;

export const MANY: ResultData = {
  columns: [
    { name: 'order_id', type: 'integer' },
    { name: 'total', type: 'decimal' },
  ],
  rows: Array.from({ length: 1000 }, (_, at) => [at + 1, `${(at + 1) * 1000}.05`]),
  truncated: true,
};

export const EMPTY: ResultData = { ...SALES, rows: [] };
export const ONE: ResultData = { ...SALES, rows: SALES.rows.slice(0, 1) };

export const PROGRAM = `root = Stack([summary, total, change, bar, line, area, pie, rows, insight, sql, definition])
summary = Text("ยอดขายสุทธิ **เดือนธันวาคม** สูงที่สุดในรอบหกเดือน\\n\\n- นับเฉพาะคำสั่งซื้อที่ชำระแล้ว\\n- ไม่รวมค่าจัดส่ง")
total = MetricCard("ยอดขายสุทธิ เดือนล่าสุด", "sales", "net_sales", 5)
change = Comparison("คำสั่งซื้อ เดือนธันวาคมเทียบกับพฤศจิกายน", "sales", "orders", 5, "sales", "orders", 4)
bar = Chart("bar", "branches", "สาขา", ["ยอดขาย"], "ยอดขายตามสาขา")
line = Chart("line", "sales", "month", ["net_sales"], "Net sales by month")
area = Chart("area", "sales", "month", ["orders"])
pie = Chart("pie", "branches", "สาขา", ["ยอดขาย"], "สัดส่วนยอดขาย")
rows = DataTable("sales", null, "รายเดือน")
insight = InsightCard("ไตรมาสสี่โตต่อเนื่อง", "ยอดขายเดือน *ธันวาคม* สูงกว่าเดือนกรกฎาคมอย่างชัดเจน", ["sales"])
sql = SqlPreview("sales")
definition = KnowledgeCard("net-sales")`;
