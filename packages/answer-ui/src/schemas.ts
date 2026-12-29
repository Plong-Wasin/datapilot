// The answer components a program may use. A property names a query result, a column and a row;
// none takes a data number (ADR 0004).
import { z } from 'zod';

/** More slices than this cannot be told apart in a pie. */
export const MAX_PIE_SLICES = 6;
export const MAX_SERIES = 4;
/** The most components one program may hold, the root included. */
export const MAX_COMPONENTS = 40;
export const CHART_KINDS = ['bar', 'line', 'area', 'pie'] as const;
export type ChartKind = (typeof CHART_KINDS)[number];

export interface Element {
  type: 'element';
  typeName: string;
  props: Record<string, unknown>;
}

export const isElement = (value: unknown): value is Element =>
  typeof value === 'object' && value !== null && (value as Element).type === 'element';

const name = z.string().min(1);
const row = z.number().int().min(0);
const names = z.array(name).min(1);
/** Words a model writes around the data: long ones would push it off the screen. */
const label = name.max(200);
const title = label.nullish();
const unit = name.max(40).nullish();
/** What the reader sees in place of the column names, one for each column shown. */
const labels = z.array(label).min(1).nullish();

// Key order is the order of the arguments in a program.
export const COMPONENTS = {
  Stack: z.object({ children: z.array(z.any()) }),
  Text: z.object({ text: name }),
  MetricCard: z.object({ label, resultId: name, column: name, row, unit }),
  Chart: z.object({
    kind: z.enum(CHART_KINDS),
    resultId: name,
    x: name,
    y: names.max(MAX_SERIES),
    title,
    labels,
  }),
  DataTable: z.object({ resultId: name, columns: names.nullish(), title, labels }),
  Comparison: z.object({
    label,
    resultId: name,
    column: name,
    row,
    baseResultId: name,
    baseColumn: name,
    baseRow: row,
    unit,
  }),
  InsightCard: z.object({ title: label, text: name, resultIds: names }),
  SqlPreview: z.object({ resultId: name }),
  KnowledgeCard: z.object({ knowledgeId: name }),
};

export type ComponentName = keyof typeof COMPONENTS;
export type Props<N extends ComponentName> = z.infer<(typeof COMPONENTS)[N]>;

export const isComponentName = (value: string): value is ComponentName =>
  Object.hasOwn(COMPONENTS, value);
