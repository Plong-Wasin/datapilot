import type { KnowledgeType } from '@datapilot/contracts';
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

type Field = keyof ReturnType<typeof fieldsOf>;
const FIELDS: Field[] = ['title', 'body', 'unit', 'sql', 'tables'];

/** The fields a version of this type can fill. */
const OF_TYPE: Partial<Record<KnowledgeType, Field[]>> = {
  metric: FIELDS,
  query: ['title', 'body', 'sql', 'tables'],
};
const PLAIN: Field[] = ['title', 'body', 'tables'];

/** Two versions side by side, with what left the one and what arrived in the other marked. */
export function Difference(props: {
  before: Version;
  after: Version;
  beforeLabel: string;
  afterLabel: string;
  /**
   * Shows every field of this type, each with what happens to it, so that nobody decides on new
   * words over an old query without seeing it.
   */
  every?: { type: KnowledgeType; changed: string; unchanged: string };
}) {
  const t = useI18n().t.knowledge.difference;
  const before = fieldsOf(props.before);
  const after = fieldsOf(props.after);
  const { every } = props;
  const shown = FIELDS.filter((field) =>
    every
      ? (OF_TYPE[every.type] ?? PLAIN).includes(field) || before[field] || after[field]
      : before[field] !== after[field],
  );
  if (shown.length === 0) return <p className="text-muted-foreground">{t.none}</p>;
  return (
    <div className="grid min-w-0 gap-4">
      {shown.map((field) => {
        const changed = before[field] !== after[field];
        const parts = difference(before[field], after[field]);
        const mono = field === 'sql' || field === 'tables' ? 'font-mono text-sm' : '';
        return (
          <div key={field} data-field={field} className="grid min-w-0 gap-2">
            <h3 className="flex flex-wrap items-baseline gap-x-3 font-semibold">
              {t[field]}
              {every ? (
                <span
                  data-mark
                  className={`text-sm font-normal ${changed ? 'text-notice-foreground' : 'text-muted-foreground'}`}
                >
                  {changed ? every.changed : every.unchanged}
                </span>
              ) : null}
            </h3>
            {changed ? (
              <div className="grid gap-px overflow-hidden rounded-md border border-border bg-border md:grid-cols-2">
                <div className={`grid min-w-0 content-start gap-1 bg-muted p-3 ${mono}`}>
                  <p className="font-sans text-sm text-muted-foreground">{props.beforeLabel}</p>
                  <Side parts={parts} show="removed" />
                </div>
                <div className={`grid min-w-0 content-start gap-1 bg-surface p-3 ${mono}`}>
                  <p className="font-sans text-sm text-muted-foreground">{props.afterLabel}</p>
                  <Side parts={parts} show="added" />
                </div>
              </div>
            ) : (
              <p
                className={`min-w-0 whitespace-pre-wrap rounded-md border border-border p-3 [overflow-wrap:anywhere] ${mono}`}
              >
                {after[field] || <span className="font-sans text-muted-foreground">{t.empty}</span>}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
