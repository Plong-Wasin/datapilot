// One React drawing for each answer component. The schemas are in `@datapilot/answer-ui`.
import {
  COMPONENTS,
  type Element,
  isComponentName,
  isElement,
  PENDING,
  type Props,
} from '@datapilot/answer-ui';
import { ArrowDown, ArrowUp, BookOpen, Minus } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { fill, useI18n } from '@/i18n';
import { useNotUsed } from '../knowledge/parts';
import { Chart } from './chart';
import { type Column, compare, formatNumber, formatter, type Value } from './format';
import { Markdown } from './markdown';
import { useMessages } from './messages';
import {
  type ResultData,
  useAnswerTimeZone,
  useKnowledge,
  useResult,
  Waiting,
  WithResult,
  WithResults,
} from './results';
import { SqlBlock } from './sql';
import { ResultTable, Truncated, ValueText } from './table';
import { DownloadUnder, useTableOf, useTableOfChart } from './tables';

function Text({ text }: Props<'Text'>) {
  const t = useMessages();
  if (text === PENDING) return <Waiting label={t.writing} />;
  return <Markdown text={text} />;
}

/** A value by column name and row, or `undefined` when the result does not hold it. */
function cell(data: ResultData, name: string, row: number) {
  const index = data.columns.findIndex((column) => column.name === name);
  const found = data.rows[row];
  if (index < 0 || !found) return undefined;
  const column = data.columns[index] as Column;
  return {
    value: found[index] as Value,
    column,
    values: data.rows.map((each) => each[index] ?? null),
  };
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 border-t border-input pt-3">
      <p className="text-muted-foreground break-words">{label}</p>
      {children}
    </div>
  );
}

const Big = ({ children, unit }: { children: ReactNode; unit?: string | null }) => (
  <p className="text-3xl font-semibold tabular-nums break-all">
    {children}
    {unit ? <span className="text-lg font-normal"> {unit}</span> : null}
  </p>
);

function Unavailable({ data }: { data: ResultData[] }) {
  const t = useMessages();
  return (
    <p className="text-muted-foreground">
      {data.some((each) => each.rows.length === 0) ? t.noRows : t.missing}
    </p>
  );
}

function MetricCard({ label, resultId, column, row, unit }: Props<'MetricCard'>) {
  const { language } = useI18n();
  const timeZone = useAnswerTimeZone();
  return (
    <WithResult id={resultId}>
      {(data) => {
        const at = cell(data, column, row);
        return (
          <Figure label={label}>
            {at ? (
              <Big unit={unit}>
                <ValueText shown={formatter(at.column, at.values, language, timeZone)(at.value)} />
              </Big>
            ) : (
              <Unavailable data={[data]} />
            )}
          </Figure>
        );
      }}
    </WithResult>
  );
}

function Comparison(props: Props<'Comparison'>) {
  const t = useMessages();
  const { language } = useI18n();
  const timeZone = useAnswerTimeZone();
  return (
    <WithResults ids={[props.resultId, props.baseResultId]}>
      {(results) => {
        const [data, baseData] = results as [ResultData, ResultData];
        const now = cell(data, props.column, props.row);
        const base = cell(baseData, props.baseColumn, props.baseRow);
        if (!now || !base) {
          return (
            <Figure label={props.label}>
              <Unavailable data={results} />
            </Figure>
          );
        }
        const change = compare(now.value, base.value);
        const Icon =
          change?.direction === 'up' ? ArrowUp : change?.direction === 'down' ? ArrowDown : Minus;
        return (
          <Figure label={props.label}>
            <Big unit={props.unit}>
              <ValueText shown={formatter(now.column, now.values, language, timeZone)(now.value)} />
            </Big>
            {change ? (
              <p className="flex flex-wrap items-center gap-x-2 tabular-nums">
                <Icon aria-hidden className="size-4 shrink-0" />
                <span className="break-all">
                  {fill(t[change.direction], {
                    difference: formatNumber(change.difference.replace(/^-/, '')),
                  })}
                </span>
                {change.percent && change.direction !== 'same' ? (
                  <span>({fill(t.percent, { percent: formatNumber(change.percent) })})</span>
                ) : null}
              </p>
            ) : null}
            <p className="text-sm text-muted-foreground break-all">
              {fill(t.compareBase, {
                value:
                  formatter(base.column, base.values, language, timeZone)(base.value)?.text ??
                  t.noValue,
              })}
            </p>
          </Figure>
        );
      }}
    </WithResults>
  );
}

function InsightCard({ title, text, resultIds }: Props<'InsightCard'>) {
  return (
    // It states a finding only while the reader can still read what it rests on.
    <WithResults ids={resultIds}>
      {(results) => (
        <div className="grid gap-2 rounded-md bg-muted p-4">
          <p className="font-semibold break-words">{title}</p>
          <Markdown text={text} />
          {results.map((data, at) => (
            <Truncated key={resultIds[at]} data={data} />
          ))}
        </div>
      )}
    </WithResults>
  );
}

function SqlPreview({ resultId }: Props<'SqlPreview'>) {
  const t = useMessages();
  return (
    <WithResult id={resultId}>
      {(data) =>
        data.sql ? (
          <details>
            <summary className="min-h-11 cursor-pointer content-center text-primary">
              {t.sql}
            </summary>
            <SqlBlock sql={data.sql} />
          </details>
        ) : (
          <p className="text-muted-foreground">{t.noSql}</p>
        )
      }
    </WithResult>
  );
}

function KnowledgeCard({ versionId }: Props<'KnowledgeCard'>) {
  const t = useMessages();
  const { language } = useI18n();
  const timeZone = useAnswerTimeZone();
  const found = useKnowledge(versionId);
  const notUsed = useNotUsed();
  if (found === 'loading') return <Waiting label={t.loading} />;
  const known = found === 'missing' ? undefined : found;
  return (
    <div className="flex gap-3 rounded-md border border-border p-4">
      <BookOpen aria-hidden className="mt-1 size-5 shrink-0 text-primary" />
      <div className="grid min-w-0">
        <p className="text-sm text-muted-foreground">{t.knowledge}</p>
        <p className="break-words">{known?.title ?? t.knowledgeMissing}</p>
        {known?.approvedAt ? (
          <p className="text-sm text-muted-foreground">
            {fill(t.knowledgeApproved, {
              date: new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone }).format(
                new Date(known.approvedAt),
              ),
            })}
          </p>
        ) : null}
        {known?.notUsed ? (
          <p className="text-sm break-words">{notUsed(known.notUsed)}</p>
        ) : known && !known.current ? (
          <p className="text-sm">{t.knowledgeChanged}</p>
        ) : null}
      </div>
    </div>
  );
}

function ChartOf({ element }: { element: Element }) {
  const props = element.props as Props<'Chart'>;
  const table = useTableOfChart(props.resultId);
  return (
    <WithResult id={props.resultId}>
      {(data) => (
        <div className="grid min-w-0 gap-2">
          <Chart data={data} {...props} table={table?.(data)} />
          <DownloadUnder element={element} data={data} />
        </div>
      )}
    </WithResult>
  );
}

const repeatsName = ({ columns }: ResultData) =>
  new Set(columns.map((column) => column.name)).size < columns.length;

function TableOf({ element }: { element: Element }) {
  const props = element.props as Props<'DataTable'>;
  const charted = useTableOf(props.resultId);
  const { state } = useResult(props.resultId);
  // A chart of the same result already holds this table, and tells of a result it cannot read.
  // It finds columns by name, so a name used twice needs the table itself.
  if (charted && !(state.status === 'ready' && repeatsName(state.data))) return null;
  return (
    <WithResult id={props.resultId}>
      {(data) => (
        <div className="grid min-w-0 gap-2">
          <ResultTable
            data={data}
            columns={props.columns}
            title={props.title}
            labels={props.labels}
          />
          <DownloadUnder element={element} data={data} />
        </div>
      )}
    </WithResult>
  );
}

/** Draws a tree that validation accepted, or the finished part of one still being written. */
export function Component({ element }: { element: Element }): ReactNode {
  const props = element.props as never;
  // A half-written program is not validated as a whole: a component with wrong arguments waits
  // for the final check instead of being drawn.
  const name = element.typeName;
  if (!isComponentName(name) || !COMPONENTS[name].safeParse(element.props).success) return null;
  switch (element.typeName) {
    case 'Stack':
      return (
        <div className="grid min-w-0 gap-6">
          {(element.props.children as unknown[]).filter(isElement).map((child, at) => (
            // Lines only ever arrive: a place keeps its position while the program is written.
            // biome-ignore lint/suspicious/noArrayIndexKey: the position is the identity.
            <Fragment key={at}>
              <Component element={child} />
            </Fragment>
          ))}
        </div>
      );
    case 'Text':
      return <Text {...(props as Props<'Text'>)} />;
    case 'MetricCard':
      return <MetricCard {...(props as Props<'MetricCard'>)} />;
    case 'Comparison':
      return <Comparison {...(props as Props<'Comparison'>)} />;
    case 'Chart':
      return <ChartOf element={element} />;
    case 'DataTable':
      return <TableOf element={element} />;
    case 'InsightCard':
      return <InsightCard {...(props as Props<'InsightCard'>)} />;
    case 'SqlPreview':
      return <SqlPreview {...(props as Props<'SqlPreview'>)} />;
    case 'KnowledgeCard':
      return <KnowledgeCard {...(props as Props<'KnowledgeCard'>)} />;
    default:
      return null;
  }
}
