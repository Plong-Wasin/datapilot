import type { KnowledgeNotUsed } from '@datapilot/contracts';
import { ArrowLeft, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTimeZone } from '@/components/shell/organization-context';
import { fill, useI18n } from '@/i18n';
import type { Version } from './api';
import type { Nav, Target } from './nav';

export function useDay() {
  const { language } = useI18n();
  const timeZone = useTimeZone();
  return (date: string | null) =>
    date
      ? new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone }).format(new Date(date))
      : '';
}

export function useWhere() {
  const { t } = useI18n();
  return (item: { workspaceId: string | null; dataSourceId: string | null }, source?: string) => {
    if (item.dataSourceId) {
      return source ? fill(t.knowledge.oneSource, { name: source }) : t.knowledge.goneSource;
    }
    return item.workspaceId ? t.knowledge.thisWorkspace : t.knowledge.whole;
  };
}

export function useTrust() {
  const { t } = useI18n();
  const day = useDay();
  return (name: string | null, date: string | null) =>
    fill(t.knowledge.trust, { name: name ?? t.knowledge.someone, date: day(date) });
}

/** Who wrote a version: a person, or DataPilot and on whose behalf. */
export function useAuthor() {
  const t = useI18n().t.knowledge;
  return (version: Pick<Version, 'origin' | 'discoveryId' | 'authorName'>) => {
    const message =
      version.origin !== 'ai'
        ? t.history.byPerson
        : version.discoveryId
          ? t.history.byDiscovery
          : t.history.byAi;
    return fill(message, { name: version.authorName ?? t.someone });
  };
}

/** Why answers do not use an approved item now, in the reader's words. */
export function useNotUsed() {
  const t = useI18n().t.knowledge.notUsed;
  return (notUsed: KnowledgeNotUsed) =>
    notUsed.reason === 'column_removed'
      ? fill(t.column_removed, { column: notUsed.column })
      : t.database_changed;
}

/** Something that keeps answers from using an item, or wants a second look. */
export function Flag({ children }: { children: ReactNode }) {
  return (
    <span className="flex gap-2 text-notice-foreground">
      <TriangleAlert aria-hidden className="mt-1 size-4 shrink-0" />
      <span className="min-w-0 flex-1">{children}</span>
    </span>
  );
}

/** The status as it is said: what was turned down with a note was sent back. */
export const versionState = ({ status, reviewNote }: Pick<Version, 'status' | 'reviewNote'>) =>
  status === 'rejected' && reviewNote ? 'sentBack' : status;

/** The way back, above a title. */
export function backLink(nav: Nav, to: Target, label: string) {
  return nav.link(
    to,
    <>
      <ArrowLeft aria-hidden />
      {label}
    </>,
  );
}

/** A part that waits, closed, until it is asked for. */
export function Fold({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="grid min-w-0">
      <summary className="min-h-11 cursor-pointer py-2 text-lg font-semibold">{title}</summary>
      <div className="grid min-w-0 gap-3 pt-2">{children}</div>
    </details>
  );
}
