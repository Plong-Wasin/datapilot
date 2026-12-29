import { Check, CircleAlert } from 'lucide-react';
import { type ComponentProps, type ReactNode, useId } from 'react';
import { useI18n } from '@/i18n';
import type { SourceStatus } from './api';

// The visible mark is small; the input under it is the 44px target.
export function Checkbox(props: ComponentProps<'input'>) {
  return (
    <span className="relative grid size-11 shrink-0 place-items-center">
      <input
        type="checkbox"
        {...props}
        className="peer absolute inset-0 size-11 cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      <span className="pointer-events-none grid size-5 place-items-center rounded-sm border-2 border-input bg-surface text-transparent peer-checked:border-primary peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring peer-disabled:opacity-40">
        <Check aria-hidden className="size-4" />
      </span>
    </span>
  );
}

/** One option of a radio group: its title, and in plain words what choosing it does. */
export function Choice({
  title,
  help,
  ...props
}: ComponentProps<'input'> & { title: string; help: string }) {
  const id = useId();
  return (
    <div className="flex gap-2 rounded-md border border-input bg-surface p-2 has-checked:border-primary has-checked:bg-muted">
      <input
        id={id}
        type="radio"
        aria-describedby={`${id}-help`}
        {...props}
        className="size-11 shrink-0 cursor-pointer appearance-none rounded-full bg-[radial-gradient(circle,var(--surface)_0_5px,var(--input)_5.5px_10px,transparent_10.5px)] checked:bg-[radial-gradient(circle,var(--primary)_0_5px,var(--surface)_5.5px_7.5px,var(--primary)_8px_10px,transparent_10.5px)]"
      />
      <div className="min-w-0 py-2">
        <label htmlFor={id} className="block cursor-pointer font-semibold">
          {title}
        </label>
        <p id={`${id}-help`} className="text-muted-foreground">
          {help}
        </p>
      </div>
    </div>
  );
}

export function TextArea({
  label,
  hint,
  ...props
}: ComponentProps<'textarea'> & { label: string; hint?: string }) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <textarea
        id={id}
        aria-describedby={hint ? `${id}-hint` : undefined}
        spellCheck={false}
        className="min-h-28 w-full min-w-0 rounded-md border border-input bg-surface px-3 py-2 font-mono text-sm"
        {...props}
      />
      {hint ? (
        <p id={`${id}-hint`} className="text-sm opacity-80">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function Code({ children, label }: { children: string; label: string }) {
  return (
    <figure className="grid min-w-0 gap-1">
      <figcaption className="text-sm font-medium">{label}</figcaption>
      <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-sm whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
        {children}
      </pre>
    </figure>
  );
}

export function Failure({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div role="alert" className="flex gap-3 rounded-md border border-destructive p-4">
      <CircleAlert aria-hidden className="mt-1 size-5 shrink-0 text-destructive" />
      <div className="grid min-w-0 flex-1 gap-2">
        <p className="font-semibold text-destructive">{title}</p>
        {children}
      </div>
    </div>
  );
}

export function StatusText({ status }: { status: SourceStatus }) {
  const { t } = useI18n();
  const bad = status === 'failed' || status === 'write_capable';
  return (
    <span className={bad ? 'text-destructive' : 'text-muted-foreground'}>
      {t.dataSources.status[status]}
    </span>
  );
}

export function Steps({ current }: { current: 1 | 2 | 3 | 4 | 5 }) {
  const { t } = useI18n();
  const names = t.dataSources.steps;
  const all = [names.type, names.details, names.sharing, names.tables, names.done];
  const text = names.label
    .replace('{current}', String(current))
    .replace('{total}', String(all.length))
    .replace('{name}', all[current - 1] ?? '');
  return (
    <div className="grid gap-2">
      <p className="font-medium">{text}</p>
      <div aria-hidden className="flex gap-1">
        {all.map((name, index) => (
          <span
            key={name}
            className={`h-1 flex-1 rounded-full ${index < current ? 'bg-primary' : 'bg-border'}`}
          />
        ))}
      </div>
    </div>
  );
}
