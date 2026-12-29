import { MODEL_TASKS } from '@datapilot/contracts';
import { fill, useI18n } from '@/i18n';
import type { Current } from './api';

/** What answers here, in names only. No controls. */
export function CurrentChoice({ current }: { current: Current }) {
  const { t } = useI18n();
  const words = t.models;
  if (!current.chosen) return <p>{words.current.none}</p>;
  const say = (entry: Current['tasks']['analysis'][number]) =>
    `${words.providers[entry.provider]} · ${entry.model} · ${entry.connectionName ?? words.platformNote}`;
  return (
    <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[max-content_1fr]">
      {MODEL_TASKS.map((task) => {
        const [first, ...fallbacks] = current.tasks[task];
        return (
          <div key={task} className="contents">
            <dt className="font-medium">{words.tasks[task]}</dt>
            <dd className="min-w-0 break-words">
              {first ? say(first) : words.choice.none}
              {fallbacks.map((entry) => (
                <span key={say(entry)} className="block text-muted-foreground">
                  {fill(words.current.fallback, { model: say(entry) })}
                </span>
              ))}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
