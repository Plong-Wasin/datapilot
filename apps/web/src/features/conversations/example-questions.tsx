import { Button } from '@/components/ui/button';
import { ErrorText } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { useAction } from '@/lib/use-action';
import type { ConversationSetup } from './api';

export function ExampleQuestions({
  setup,
  onAsk,
  limit,
}: {
  setup: ConversationSetup;
  onAsk: (question: string) => Promise<void>;
  /** At most this many. */
  limit?: number;
}) {
  const { t } = useI18n();
  const words = t.conversations.exampleQuestions;
  const action = useAction();
  const offered = setup.exampleQuestions.slice(0, limit);
  if (offered.length === 0) return null;
  const sample = new Set(
    setup.dataSources.filter((source) => source.sample).map((source) => source.id),
  );
  // With made-up data only, the screen says so once; beside real data, each question says it.
  const mixed = offered.some((each) => !sample.has(each.dataSourceId));
  return (
    <section className="grid gap-3">
      <h2 className="text-lg font-semibold">{words.title}</h2>
      <ul className="grid gap-2">
        {offered.map((each, at) => {
          const question = fill(words[each.kind], {
            table: each.table,
            column: each.column ?? '',
            by: each.by ?? '',
          });
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: two tables may carry the same name.
            <li key={`${at} ${each.dataSourceId} ${each.kind} ${each.table}`}>
              <Button
                variant="outline"
                className="w-full justify-start text-left font-normal [overflow-wrap:anywhere]"
                disabled={action.busy}
                onClick={() => void action.run(() => onAsk(question))}
              >
                <span className="min-w-0">
                  {question}
                  {mixed && sample.has(each.dataSourceId) ? (
                    <span className="block text-sm text-muted-foreground">
                      {t.conversations.madeUp}
                    </span>
                  ) : null}
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
      <ErrorText error={action.error} />
    </section>
  );
}
