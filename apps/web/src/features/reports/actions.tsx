// What can be done with an answer: keep it as a report, and take its results away as CSV.
import { citedResultIds, validateProgram } from '@datapilot/answer-ui';
import { Bookmark, CircleAlert, Download } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { ErrorText, Notice } from '@/components/ui/states';
import { Answer, type AnswerProps } from '@/features/answer/answer';
import type { ResultData } from '@/features/answer/results';
import { fill, useI18n } from '@/i18n';
import { ApiError } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { downloadCsv, type Place, resultCsvPath, saveReport } from './api';

const TITLE_LENGTH = 120;

export type DownloadKind = 'table' | 'chart' | 'data';

/** One result as a file. The label says how many rows the file holds. */
export function DownloadCsv({
  path,
  data,
  kind,
  from,
}: {
  path: string;
  data: Pick<ResultData, 'rows' | 'truncated'>;
  kind: DownloadKind;
  /** What the rows are read from, which a refusal names. */
  from: 'result' | 'report';
}) {
  const { t, language } = useI18n();
  const words = t.reports;
  const action = useAction();
  const count = data.rows.length;
  const rows = fill(count === 1 ? words.rows.one : words.rows.other, {
    count: count.toLocaleString(language === 'th' ? 'th-TH' : 'en-GB'),
  });
  const label = data.truncated
    ? words.downloadCut
    : { table: words.downloadTable, chart: words.downloadChart, data: words.downloadData }[kind];
  const refused =
    action.error instanceof ApiError && [403, 404].includes(action.error.status)
      ? words.downloadRefused[from]
      : undefined;
  return (
    <div className="grid min-w-0 justify-items-start gap-1">
      <Button
        variant="outline"
        className="h-auto max-w-full"
        disabled={action.busy}
        onClick={() => void action.run(() => downloadCsv(path))}
      >
        <Download aria-hidden />
        {fill(label, { rows })}
      </Button>
      {refused ? (
        <p role="alert" className="flex gap-2 text-destructive">
          <CircleAlert aria-hidden className="mt-1 size-4 shrink-0" />
          {refused}
        </p>
      ) : (
        <ErrorText error={action.error} />
      )}
    </div>
  );
}

function SaveReport({
  place,
  runId,
  question,
  title,
  setTitle,
}: {
  place: Place;
  runId: string;
  question: string;
  /** The name being written, while the form is open. */
  title: string | undefined;
  setTitle: (title: string | undefined) => void;
}) {
  const { t } = useI18n();
  const words = t.reports;
  const [saved, setSaved] = useState<string>();
  const action = useAction();

  if (saved) {
    return (
      <div role="status" className="grid justify-items-start gap-2">
        <p>{words.saved}</p>
        <Button asChild variant="outline">
          <a href={`/o/${place.organizationId}/w/${place.workspaceId}/reports/${saved}`}>
            {words.open}
          </a>
        </Button>
      </div>
    );
  }
  if (title === undefined) {
    return (
      <Button variant="outline" onClick={() => setTitle(question.slice(0, TITLE_LENGTH))}>
        <Bookmark aria-hidden />
        {words.save}
      </Button>
    );
  }
  return (
    <form
      className="grid basis-full gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!title.trim()) return;
        void action.run(async () => {
          setSaved((await saveReport(place, runId, title)).id);
          setTitle(undefined);
        });
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setTitle(undefined);
      }}
    >
      <Field
        label={words.name}
        value={title}
        maxLength={TITLE_LENGTH}
        autoFocus
        onChange={(event) => setTitle(event.target.value)}
      />
      <Notice>
        <p>{words.shares}</p>
      </Notice>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={action.busy || !title.trim()}>
          {words.saveConfirm}
        </Button>
        <Button variant="outline" onClick={() => setTitle(undefined)}>
          {t.app.cancel}
        </Button>
      </div>
      <ErrorText error={action.error} />
    </form>
  );
}

/**
 * An answer, with what can be done with it: each result it shows can be taken away as CSV, and
 * the whole kept as a report. While the report is being named only the form offers anything.
 */
export function SavableAnswer({
  place,
  runId,
  question,
  offer,
  ...answer
}: AnswerProps & {
  place: Place;
  runId: string;
  question: string;
  /** False where the answer can be neither saved nor downloaded. */
  offer: boolean;
}) {
  const [title, setTitle] = useState<string>();
  // What the answer shows, results of earlier questions included.
  const checked = answer.program ? validateProgram(answer.program) : null;
  const offered = offer && checked?.ok === true && citedResultIds(checked.root).length > 0;
  return (
    <>
      <Answer
        {...answer}
        download={
          offered && title === undefined
            ? (resultId, data, kind) => (
                <DownloadCsv
                  path={resultCsvPath(place, resultId)}
                  data={data}
                  kind={kind}
                  from="result"
                />
              )
            : undefined
        }
      />
      {offered ? (
        <div className="flex flex-wrap items-start gap-2">
          <SaveReport
            place={place}
            runId={runId}
            question={question}
            title={title}
            setTitle={setTitle}
          />
        </div>
      ) : null}
    </>
  );
}
