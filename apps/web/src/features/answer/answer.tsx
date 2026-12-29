import { type Element, isElement, partialTree, validateProgram } from '@datapilot/answer-ui';
import { useMemo } from 'react';
import { Component } from './components';
import { Markdown } from './markdown';
import { useMessages } from './messages';
import { type AnswerSources, ResultsProvider, Waiting, WithResult } from './results';
import { ResultTable } from './table';
import { TablesProvider } from './tables';

export type { AnswerSources, ResultData } from './results';

export interface AnswerProps extends AnswerSources {
  /** The OpenUI Lang program, whole or still arriving. */
  program: string | null;
  /** The answer in words, shown when the program cannot be. */
  text: string;
  /** The results the answer cites, shown as tables when the program cannot be. */
  resultIds: string[];
  streaming?: boolean;
}

/** Whether the model wrote any of the words drawn: in text, a title or a label. */
function holdsWords({ typeName, props }: Element): boolean {
  if (['Text', 'InsightCard', 'MetricCard', 'Comparison'].includes(typeName)) return true;
  if (props.title || props.labels) return true;
  return Array.isArray(props.children) && props.children.filter(isElement).some(holdsWords);
}

export function Answer({ program, text, resultIds, streaming, ...sources }: AnswerProps) {
  const t = useMessages();
  const tree = useMemo(() => {
    if (!program) return null;
    if (streaming) return partialTree(program);
    const result = validateProgram(program);
    return result.ok ? result.root : null;
  }, [program, streaming]);
  const written = tree ? holdsWords(tree) : !streaming && text !== '';
  return (
    <ResultsProvider sources={sources}>
      <div className="grid min-w-0 gap-6" aria-busy={streaming || undefined}>
        {tree ? (
          <TablesProvider tree={tree}>
            <Component element={tree} />
          </TablesProvider>
        ) : streaming ? (
          <Waiting label={t.writing} />
        ) : (
          <>
            {program ? <p className="text-muted-foreground">{t.fallback}</p> : null}
            {text ? <Markdown text={text} /> : null}
            {resultIds.map((id) => (
              <WithResult key={id} id={id}>
                {(data) => <ResultTable data={data} />}
              </WithResult>
            ))}
          </>
        )}
        {written ? <p className="text-sm text-muted-foreground">{t.written}</p> : null}
      </div>
    </ResultsProvider>
  );
}
