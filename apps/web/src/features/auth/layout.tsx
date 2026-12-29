import type { ReactNode } from 'react';
import { Preferences } from '@/components/preferences';
import { Heading } from '@/components/ui/states';
import { useI18n } from '@/i18n';

/** The branded panel around screens outside an organization. */
export function AuthLayout({ title, children }: { title?: string; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="grid min-h-dvh grid-rows-[auto_1fr] md:grid-cols-[22rem_1fr] md:grid-rows-1">
      <div className="bg-sidebar p-6 text-sidebar-foreground md:p-10">
        <p className="text-2xl font-semibold">DataPilot</p>
        <p className="mt-2 max-w-prose text-sidebar-muted">{t.auth.tagline}</p>
      </div>
      <main className="flex min-w-0 flex-col justify-between gap-10 p-6 md:p-10">
        <div className="grid w-full max-w-sm gap-6">
          {title ? <Heading>{title}</Heading> : null}
          {children}
        </div>
        <div className="max-w-sm">
          <Preferences />
        </div>
      </main>
    </div>
  );
}
