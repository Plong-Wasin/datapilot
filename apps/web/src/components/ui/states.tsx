import { CircleAlert, Info, LoaderCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { useI18n } from '@/i18n';
import { ApiError } from '@/lib/api';
import { errorMessage } from '@/lib/errors';
import { useHeading } from '@/lib/navigation';
import { cn } from '@/lib/utils';
import { Button } from './button';

export function Heading({ children }: { children: string }) {
  const ref = useHeading(children);
  return (
    <h1
      ref={ref}
      tabIndex={-1}
      // A title somebody typed may be Thai whatever the interface speaks, and wraps as Thai does.
      lang={/\p{Script=Thai}/u.test(children) ? 'th' : undefined}
      className="text-2xl font-semibold break-words outline-none"
    >
      {children}
    </h1>
  );
}

export function Page({
  title,
  help,
  back,
  children,
}: {
  title: string;
  help?: string;
  /** The way back, which stands above the title. */
  back?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid max-w-3xl gap-10">
      <header className="grid gap-1">
        {back ? <div>{back}</div> : null}
        <Heading>{title}</Heading>
        {help ? <p className="max-w-prose text-muted-foreground">{help}</p> : null}
      </header>
      {children}
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-3">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** Rows divided by rules, the shape of every list here. */
export function Rows({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-border border-y border-border">{children}</ul>;
}

export function Loading() {
  const { t } = useI18n();
  return (
    <p role="status" className="flex items-center gap-2 py-4 text-muted-foreground">
      <LoaderCircle aria-hidden className="size-5 animate-spin" />
      {t.app.loading}
    </p>
  );
}

export function Empty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="grid justify-items-start gap-3 rounded-md border border-dashed border-input p-4">
      <p className="text-muted-foreground">{children}</p>
      {action}
    </div>
  );
}

/** Something the reader should know before acting, such as what gets recorded or shared. */
export function Notice({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex gap-3 rounded-md bg-notice p-4 text-notice-foreground', className)}>
      <Info aria-hidden className="mt-0.5 size-5 shrink-0" />
      <div className="grid min-w-0 flex-1 gap-3">{children}</div>
    </div>
  );
}

export function ErrorText({ error }: { error: unknown }) {
  const { t } = useI18n();
  if (!error) return null;
  return (
    <p role="alert" className="flex gap-2 text-destructive">
      <CircleAlert aria-hidden className="mt-1 size-4 shrink-0" />
      {errorMessage(t, error)}
    </p>
  );
}

/** A screen that could not load: no permission, not found, or a failure worth retrying. */
export function LoadFailure({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useI18n();
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 403) return <NoPermission />;
  if (status === 404) {
    return <Blocked title={t.errors.notFoundTitle} help={t.errors.notFoundHelp} />;
  }
  return (
    <div className="grid justify-items-start gap-3">
      <ErrorText error={error} />
      <Button variant="outline" onClick={onRetry}>
        {t.app.retry}
      </Button>
    </div>
  );
}

function Blocked({ title, help }: { title: string; help: string }) {
  return (
    <div className="grid max-w-prose gap-2">
      <Heading>{title}</Heading>
      <p className="text-muted-foreground">{help}</p>
    </div>
  );
}

export function NoPermission() {
  const { t } = useI18n();
  return <Blocked title={t.errors.noPermissionTitle} help={t.errors.noPermissionHelp} />;
}
