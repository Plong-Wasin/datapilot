// What can be done with an answer: keep it as a report, and take its results away as CSV.
import { Bookmark, Download } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { ErrorText, Notice } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { useAction } from '@/lib/use-action';
import { downloadCsv, type Place, resultCsvPath, saveReport } from './api';

const TITLE_LENGTH = 120;

export function DownloadCsv({ path, number }: { path: string; number?: number }) {
  const { t } = useI18n();
  const action = useAction();
  return (
    <div className="grid justify-items-start gap-1">
      <Button
        variant="outline"
        disabled={action.busy}
        onClick={() => void action.run(() => downloadCsv(path))}
      >
        <Download aria-hidden />
        {number === undefined
          ? t.reports.download
          : fill(t.reports.downloadNumbered, { number: String(number) })}
      </Button>
      <ErrorText error={action.error} />
    </div>
  );
}

function SaveReport({ place, runId, question }: { place: Place; runId: string; question: string }) {
  const { t } = useI18n();
  const words = t.reports;
  const [title, setTitle] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const action = useAction();

  if (saved) {
    return (
      <p role="status" className="flex min-h-11 flex-wrap items-center gap-x-3">
        {words.saved}
        <a
          className="inline-flex min-h-11 items-center text-primary underline underline-offset-4"
          href={`/o/${place.organizationId}/w/${place.workspaceId}/reports/${saved}`}
        >
          {words.open}
        </a>
      </p>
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
        void action.run(async () => setSaved((await saveReport(place, runId, title)).id));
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

/** Under an answer that shows results. */
export function AnswerActions({
  place,
  runId,
  question,
  resultIds,
}: {
  place: Place;
  runId: string;
  question: string;
  resultIds: string[];
}) {
  if (resultIds.length === 0) return null;
  return (
    <div className="flex flex-wrap items-start gap-2">
      <SaveReport place={place} runId={runId} question={question} />
      {resultIds.map((resultId, at) => (
        <DownloadCsv
          key={resultId}
          path={resultCsvPath(place, resultId)}
          number={resultIds.length > 1 ? at + 1 : undefined}
        />
      ))}
    </div>
  );
}
