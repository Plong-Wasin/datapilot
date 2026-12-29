import { useI18n } from '@/i18n';
import type { Version } from './api';
import { fieldsOf } from './content-view';
import { difference, type Part } from './diff';

function Side({ parts, show }: { parts: Part[]; show: 'removed' | 'added' }) {
  const shown = parts.filter((part) => part.kind === 'same' || part.kind === show);
  return (
    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
      {shown.map((part, index) => {
        const key = `${index}-${part.kind}`;
        if (part.kind === 'removed') {
          return (
            <del key={key} className="rounded-sm bg-destructive/15 decoration-destructive">
              {part.text}
            </del>
          );
        }
        if (part.kind === 'added') {
          return (
            <ins
              key={key}
              className="rounded-sm bg-primary/15 decoration-primary underline-offset-4"
            >
              {part.text}
            </ins>
          );
        }
        return <span key={key}>{part.text}</span>;
      })}
    </p>
  );
}

/** Two versions side by side, with what left the one and what arrived in the other marked. */
export function Difference(props: {
  before: Version;
  after: Version;
  beforeLabel: string;
  afterLabel: string;
}) {
  const t = useI18n().t.knowledge.difference;
  const before = fieldsOf(props.before);
  const after = fieldsOf(props.after);
  const changed = (['title', 'body', 'unit', 'sql', 'tables'] as const).filter(
    (field) => before[field] !== after[field],
  );
  if (changed.length === 0) return <p className="text-muted-foreground">{t.none}</p>;
  return (
    <div className="grid min-w-0 gap-4">
      {changed.map((field) => {
        const parts = difference(before[field], after[field]);
        const mono = field === 'sql' || field === 'tables' ? 'font-mono text-sm' : '';
        return (
          <div key={field} className="grid gap-2">
            <h3 className="font-semibold">{t[field]}</h3>
            <div className="grid gap-px overflow-hidden rounded-md border border-border bg-border md:grid-cols-2">
              <div className={`grid content-start gap-1 bg-muted p-3 ${mono}`}>
                <p className="font-sans text-sm text-muted-foreground">{props.beforeLabel}</p>
                <Side parts={parts} show="removed" />
              </div>
              <div className={`grid content-start gap-1 bg-surface p-3 ${mono}`}>
                <p className="font-sans text-sm text-muted-foreground">{props.afterLabel}</p>
                <Side parts={parts} show="added" />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
