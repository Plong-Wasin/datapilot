import { type ComponentProps, type ReactNode, useId } from 'react';
import { cn } from '@/lib/utils';

const control =
  'min-h-11 w-full min-w-0 rounded-md border border-input bg-surface px-3 py-2 text-base text-foreground aria-invalid:border-destructive disabled:opacity-60';

type Extra = { label: string; hint?: string; error?: string };

/** The hint and the error under a control, tied to it for screen readers. */
function useDescription({ hint, error }: Omit<Extra, 'label'>) {
  const id = useId();
  const describedBy = [error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(' ');
  return {
    id,
    aria: {
      'aria-invalid': error ? true : undefined,
      'aria-describedby': describedBy || undefined,
    },
    below: (
      <>
        {error ? (
          <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {hint ? (
          <p id={`${id}-hint`} className="text-sm opacity-80">
            {hint}
          </p>
        ) : null}
      </>
    ),
  };
}

export function Field({
  label,
  hint,
  error,
  className,
  ...props
}: ComponentProps<'input'> & Extra) {
  const { id, aria, below } = useDescription({ hint, error });
  return (
    <div className={cn('grid gap-1', className)}>
      <label htmlFor={id} className="font-medium break-words">
        {label}
      </label>
      <input id={id} className={cn(control, 'read-only:bg-muted')} {...aria} {...props} />
      {below}
    </div>
  );
}

/** A native select: it works by touch and keyboard everywhere. */
export function Select({
  label,
  hint,
  error,
  hideLabel = false,
  className,
  children,
  ...props
}: ComponentProps<'select'> & Extra & { hideLabel?: boolean; children: ReactNode }) {
  const { id, aria, below } = useDescription({ hint, error });
  return (
    <div className={cn('grid min-w-0 content-start gap-1', className)}>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'font-medium'}>
        {label}
      </label>
      <select id={id} className={cn(control, 'truncate px-2')} {...aria} {...props}>
        {children}
      </select>
      {below}
    </div>
  );
}
