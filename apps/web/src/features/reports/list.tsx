import type { ReactNode } from 'react';
import { Empty, LoadFailure, Loading, Rows } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { useLoad } from '@/lib/use-load';
import { listReports, type Place } from './api';
import { moment } from './dates';

export function ReportList({
  place,
  canAsk,
  askLink,
}: {
  place: Place;
  /** Whether the reader can ask a question, and so save a report. */
  canAsk: boolean;
  askLink?: ReactNode;
}) {
  const { t, language } = useI18n();
  const words = t.reports;
  const loaded = useLoad(place.workspaceId, () => listReports(place));
  if (loaded.error) return <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  if (!loaded.data) return <Loading />;
  if (loaded.data.length === 0) {
    return canAsk ? (
      <Empty action={askLink}>{words.empty}</Empty>
    ) : (
      <Empty>{words.emptyViewer}</Empty>
    );
  }
  return (
    <Rows>
      {loaded.data.map((report) => (
        <li key={report.id} className="grid gap-1 py-2">
          <a
            className="flex min-h-11 items-center font-medium text-primary [overflow-wrap:anywhere]"
            href={`/o/${place.organizationId}/w/${place.workspaceId}/reports/${report.id}`}
          >
            {report.title}
          </a>
          {report.dataAt ? (
            <p>
              {fill(words.dataAsOf, { date: moment(report.dataAt, language, report.timeZone) })}
            </p>
          ) : null}
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {fill(words.savedBy, {
              name: report.authorName ?? words.someone,
              date: moment(report.createdAt, language, report.timeZone),
            })}
          </p>
          {report.hidden ? (
            <p className="justify-self-start rounded-md bg-notice px-2 py-1 text-sm text-notice-foreground">
              {words.badge}
            </p>
          ) : null}
        </li>
      ))}
    </Rows>
  );
}
