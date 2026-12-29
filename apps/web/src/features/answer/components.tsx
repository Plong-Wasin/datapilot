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
import { fill } from '@/i18n';
import { Chart } from './chart';
import { type Column, compare, formatNumber, formatValue, type Value } from './format';
import { Markdown } from './markdown';
import { useMessages } from './messages';
import { type ResultData, useSources, Waiting, WithResult, WithResults } from './results';
import { NoValue, ResultTable, Truncated } from './table';

function Written() {
  const t = useMessages();
  return <p className="text-sm text-muted-foreground">{t.written}</p>;
}

function Text({ text }: Props<'Text'>) {
  const t = useMessages();
  if (text === PENDING) return <Waiting label={t.writing} />;
  return (
    <div className="grid gap-1">
      <Markdown text={text} />
      <Written />
    </div>
  );
}

/** A value by column name and row, or `undefined` when the result does not hold it. */
function cell(data: ResultData, name: string, row: number) {
  const index = data.columns.findIndex((column) => column.name === name);
  const found = data.rows[row];
  if (index < 0 || !found) return undefined;
  return { value: found[index] as Value, column: data.columns[index] as Column };
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1 border-t border-input pt-3">
      <p className="text-muted-foreground break-words">{label}</p>
      {children}
    </div>
  );
}

const Big = ({ children }: { children: ReactNode }) => (
  <p className="text-3xl font-semibold tabular-nums break-all">{children}</p>
);

function Unavailable({ data }: { data: ResultData[] }) {
  const t = useMessages();
  return (
    <p className="text-muted-foreground">
      {data.some((each) => each.rows.length === 0) ? t.noRows : t.missing}
    </p>
  );
}

function MetricCard({ label, resultId, column, row }: Props<'MetricCard'>) {
  return (
    <WithResult id={resultId}>
      {(data) => {
        const at = cell(data, column, row);
        return (
          <Figure label={label}>
            {at ? (
              <Big>{formatValue(at.value, at.column) ?? <NoValue />}</Big>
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
            <Big>{formatValue(now.value, now.column) ?? <NoValue />}</Big>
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
              {fill(t.compareBase, { value: formatValue(base.value, base.column) ?? t.noValue })}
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
          <Written />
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
            <pre className="overflow-x-auto rounded-md bg-muted p-3 text-sm">
              <code>{data.sql}</code>
            </pre>
          </details>
        ) : (
          <p className="text-muted-foreground">{t.noSql}</p>
        )
      }
    </WithResult>
  );
}

function KnowledgeCard({ knowledgeId }: Props<'KnowledgeCard'>) {
  const t = useMessages();
  const title = useSources().sources.knowledge?.get(knowledgeId);
  return (
    <div className="flex gap-3 rounded-md border border-border p-4">
      <BookOpen aria-hidden className="mt-1 size-5 shrink-0 text-primary" />
      <div className="grid min-w-0">
        <p className="text-sm text-muted-foreground">{t.knowledge}</p>
        <p className="break-words">{title ?? t.knowledgeMissing}</p>
      </div>
    </div>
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
    case 'Chart': {
      const chart = props as Props<'Chart'>;
      return (
        <WithResult id={chart.resultId}>{(data) => <Chart data={data} {...chart} />}</WithResult>
      );
    }
    case 'DataTable': {
      const table = props as Props<'DataTable'>;
      return (
        <WithResult id={table.resultId}>
          {(data) => <ResultTable data={data} columns={table.columns} title={table.title} />}
        </WithResult>
      );
    }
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
