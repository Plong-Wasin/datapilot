import { type Element, isElement, validateProgram } from '@datapilot/answer-ui';
import { Pencil, RotateCcw } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/confirm';
import { Field } from '@/components/ui/field';
import { ErrorText, Heading, LoadFailure, Loading, Notice } from '@/components/ui/states';
import { Answer } from '@/features/answer/answer';
import { SqlBlock } from '@/features/answer/sql';
import { loadKnowledge } from '@/features/conversations/api';
import { fill, useI18n } from '@/i18n';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { DownloadCsv } from './actions';
import {
  deleteReport,
  getReport,
  type Place,
  type Report,
  refreshReport,
  renameReport,
  reportCsvPath,
} from './api';
import { moment } from './dates';

function Title({
  report,
  onRename,
  children,
}: {
  /** Read first under the title. */
  children: ReactNode;
  report: Report;
  onRename: (title: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const words = t.reports;
  const [editing, setEditing] = useState<string>();
  const action = useAction();
  if (editing === undefined) {
    return (
      <div className="grid justify-items-start gap-2">
        <Heading>{report.title}</Heading>
        {children}
        {report.canManage ? (
          <Button variant="ghost" onClick={() => setEditing(report.title)}>
            <Pencil aria-hidden />
            {words.rename}
          </Button>
        ) : null}
      </div>
    );
  }
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!editing.trim()) return;
        void action.run(async () => {
          await onRename(editing);
          setEditing(undefined);
        });
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setEditing(undefined);
      }}
    >
      <Field
        label={words.name}
        value={editing}
        maxLength={120}
        autoFocus
        onChange={(event) => setEditing(event.target.value)}
      />
      <div className="flex gap-2">
        <Button type="submit" disabled={action.busy || !editing.trim()}>
          {t.app.save}
        </Button>
        <Button variant="outline" onClick={() => setEditing(undefined)}>
          {t.app.cancel}
        </Button>
      </div>
      <ErrorText error={action.error} />
      {children}
    </form>
  );
}

/** Whether the model wrote findings of its own. Titles, labels and units describe columns. */
function states({ typeName, props }: Element): boolean {
  if (typeName === 'Text' || typeName === 'InsightCard') return true;
  return Array.isArray(props.children) && props.children.filter(isElement).some(states);
}

/** A refresh changes the rows and leaves the words as they were written. */
function Outdated({ report }: { report: Report }) {
  const { t } = useI18n();
  const checked = report.program ? validateProgram(report.program) : undefined;
  if (!report.refreshedAt || !checked?.ok || !states(checked.root)) return null;
  return (
    <Notice>
      <p>{t.reports.outdated}</p>
    </Notice>
  );
}

function Rows({ place, report }: { place: Place; report: Report }) {
  const { t } = useI18n();
  const words = t.reports;
  const results = new Map(report.results.map((result) => [result.resultId, result]));
  const statements = report.results.flatMap((result) => (result.sql ? [result] : []));
  return (
    <>
      {report.sources.some((source) => source.sample) ? (
        <p className="justify-self-start rounded-md bg-notice px-2 py-1 text-sm text-notice-foreground">
          {words.madeUp}
        </p>
      ) : null}
      <Outdated report={report} />
      <Answer
        // Rows that changed are read anew.
        key={report.refreshedAt ?? report.createdAt}
        program={report.program}
        text=""
        timeZone={report.countedIn}
        download={(resultId, data, kind) => (
          <DownloadCsv
            path={reportCsvPath(place, report.id, resultId)}
            data={data}
            kind={kind}
            from="report"
          />
        )}
        resultIds={report.results.map((result) => result.resultId)}
        loadKnowledge={(versionId) => loadKnowledge(place, versionId)}
        loadResult={async (resultId) => {
          const found = results.get(resultId);
          if (!found) throw new Error('not in this report');
          return { ...found, sql: found.sql ?? undefined };
        }}
      />
      {statements.length > 0 ? (
        <details className="rounded-md border border-border">
          <summary className="min-h-11 cursor-pointer content-center px-3 text-primary">
            {words.sql}
          </summary>
          <div className="grid min-w-0 gap-3 border-t border-border p-3">
            {statements.map((result) => (
              <SqlBlock key={result.resultId} sql={result.sql ?? ''} />
            ))}
          </div>
        </details>
      ) : null}
    </>
  );
}

/** One report: who saved it and when, what it shows, and what its reader may do with it. */
export function ReportView({
  place,
  reportId,
  onDeleted,
}: {
  place: Place;
  reportId: string;
  onDeleted: () => void;
}) {
  const { t, language } = useI18n();
  const words = t.reports;
  const loaded = useLoad(reportId, () => getReport(place, reportId));
  const refresh = useAction();
  const remove = useAction();
  const report = loaded.data;
  if (loaded.error) return <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  if (!report) return <Loading />;
  const date = (at: string) => moment(at, language, report.timeZone);
  return (
    <div className="grid min-w-0 max-w-3xl content-start gap-6">
      <header className="grid gap-2">
        <Title
          report={report}
          onRename={async (title) => {
            await renameReport(place, reportId, title);
            await loaded.reload();
          }}
        >
          {report.dataAt ? <p>{fill(words.dataAsOf, { date: date(report.dataAt) })}</p> : null}
          {!report.canManage && !report.hidden ? <p>{words.askSaver}</p> : null}
        </Title>
        <div className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          <p>
            {fill(words.savedBy, {
              name: report.authorName ?? words.someone,
              date: date(report.createdAt),
            })}
          </p>
          {report.refreshedAt ? (
            <p>
              {fill(words.refreshedBy, {
                name: report.refreshedByName ?? words.someone,
                date: date(report.refreshedAt),
              })}
            </p>
          ) : null}
        </div>
      </header>
      {report.canRefresh ? (
        <div className="grid justify-items-start gap-1">
          <Button
            variant="outline"
            disabled={refresh.busy}
            onClick={() =>
              void refresh.run(async () => {
                await refreshReport(place, reportId);
                await loaded.reload();
              })
            }
          >
            <RotateCcw aria-hidden className={refresh.busy ? 'animate-spin' : undefined} />
            {refresh.busy ? words.refreshing : words.refresh}
          </Button>
          <p className="max-w-prose text-sm text-muted-foreground">{words.refreshHelp}</p>
          <ErrorText error={refresh.error} />
        </div>
      ) : null}
      {report.hidden ? (
        <Notice>
          <p className="font-medium">
            {report.hidden === 'table_not_allowed' ? words.hidden.title : words.hidden.removedTitle}
          </p>
          <p>{words.hidden[report.hidden]}</p>
        </Notice>
      ) : (
        <Rows place={place} report={report} />
      )}
      {report.canManage ? (
        <div className="flex flex-wrap items-start gap-2 border-t border-border pt-4">
          <Confirm
            label={words.delete}
            consequence={fill(words.deleteConsequence, { title: report.title })}
            confirmLabel={words.deleteConfirm}
            disabled={remove.busy}
            onConfirm={() =>
              remove.run(async () => {
                await deleteReport(place, reportId);
                onDeleted();
              })
            }
          />
          <ErrorText error={remove.error} />
        </div>
      ) : null}
    </div>
  );
}
