import { TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTimeZone } from '@/components/shell/organization-context';
import { fill, useI18n } from '@/i18n';
import type { Version } from './api';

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
  return (version: Version) => {
    const message =
      version.origin !== 'ai'
        ? t.history.byPerson
        : version.discoveryId
          ? t.history.byDiscovery
          : t.history.byAi;
    return fill(message, { name: version.authorName ?? t.someone });
  };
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
