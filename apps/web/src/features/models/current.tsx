import { MODEL_TASKS } from '@datapilot/contracts';
import { fill, useI18n } from '@/i18n';
import type { Current } from './api';

/** What answers here, in names only. No controls. */
export function CurrentChoice({ current, none }: { current: Current; none?: string }) {
  const { t } = useI18n();
  const words = t.models;
  if (!current.chosen) return <p>{none ?? words.current.none}</p>;
  const say = (entry: Current['default'][number]) =>
    `${words.providers[entry.provider]} · ${entry.model} · ${entry.connectionName ?? words.platformNote}`;
  const list = (entries: Current['default']) => {
    const [first, ...fallbacks] = entries;
    return (
      <>
        {first ? say(first) : words.choice.none}
        {fallbacks.map((entry) => (
          <span key={say(entry)} className="block text-muted-foreground">
            {fill(words.current.fallback, { model: say(entry) })}
          </span>
        ))}
      </>
    );
  };
  const same = (a: Current['default'], b: Current['default']) =>
    JSON.stringify(a) === JSON.stringify(b);
  const [one, ...others] = MODEL_TASKS.map((task) => current.tasks[task]);
  const rows =
    one && others.every((each) => same(one, each))
      ? [{ label: words.current.all, entries: one }]
      : [
          { label: words.current.default, entries: current.default },
          ...MODEL_TASKS.filter((task) => !same(current.tasks[task], current.default)).map(
            (task) => ({ label: words.tasks[task], entries: current.tasks[task] }),
          ),
        ];
  return (
    <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[max-content_1fr]">
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="font-medium">{row.label}</dt>
          <dd className="min-w-0 break-words">{list(row.entries)}</dd>
        </div>
      ))}
    </dl>
  );
}
