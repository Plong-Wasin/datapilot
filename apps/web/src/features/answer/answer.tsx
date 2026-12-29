import { partialTree, validateProgram } from '@datapilot/answer-ui';
import { useMemo } from 'react';
import { Component } from './components';
import { Markdown } from './markdown';
import { useMessages } from './messages';
import { type AnswerSources, ResultsProvider, Waiting, WithResult } from './results';
import { ResultTable } from './table';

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

export function Answer({ program, text, resultIds, streaming, ...sources }: AnswerProps) {
  const t = useMessages();
  const tree = useMemo(() => {
    if (!program) return null;
    if (streaming) return partialTree(program);
    const result = validateProgram(program);
    return result.ok ? result.root : null;
  }, [program, streaming]);
  return (
    <ResultsProvider sources={sources}>
      <div className="grid min-w-0 gap-6" aria-busy={streaming || undefined}>
        {tree ? (
          <Component element={tree} />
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
      </div>
    </ResultsProvider>
  );
}
