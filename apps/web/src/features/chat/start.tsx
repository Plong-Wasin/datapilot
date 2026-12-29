// Where a new conversation begins: the box and suggested questions, or, when nothing can be
// answered yet, what is missing and who can fix it.
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorText, LoadFailure, Loading, Notice, Page } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { type ChatSetup, getChatSetup, type Place, startConversation } from './api';
import { Composer } from './composer';
import { type ModelHelp, names } from './run-view';

function Missing({ text, fix, who }: { text: string; fix?: ReactNode; who?: string }) {
  return (
    <Notice>
      <p>{text}</p>
      {who ? <p className="[overflow-wrap:anywhere]">{who}</p> : null}
      {fix}
    </Notice>
  );
}

function Suggestions({
  setup,
  onAsk,
}: {
  setup: ChatSetup;
  onAsk: (question: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const words = t.chat.suggestions;
  const action = useAction();
  if (setup.suggestions.length === 0) return null;
  const sample = new Set(
    setup.dataSources.filter((source) => source.sample).map((source) => source.id),
  );
  return (
    <section className="grid gap-3">
      <h2 className="text-lg font-semibold">{words.title}</h2>
      <ul className="grid gap-2">
        {setup.suggestions.map((each) => {
          const question = fill(words[each.kind], {
            table: each.table,
            column: each.column ?? '',
            by: each.by ?? '',
          });
          return (
            <li key={`${each.dataSourceId} ${each.kind} ${each.table}`}>
              <Button
                variant="outline"
                className="w-full justify-start text-left font-normal [overflow-wrap:anywhere]"
                disabled={action.busy}
                onClick={() => void action.run(() => onAsk(question))}
              >
                <span className="min-w-0">
                  {question}
                  {sample.has(each.dataSourceId) ? (
                    <span className="block text-sm text-muted-foreground">{t.chat.madeUp}</span>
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

export function Start(props: {
  place: Place;
  models: ModelHelp;
  /** Whether the reader manages data sources. */
  manageSources: boolean;
  /** A link to the data sources, around these words. */
  sourcesLink: (words: string) => ReactNode;
  onStarted: (conversationId: string) => void;
}) {
  const { t } = useI18n();
  const words = t.chat;
  const { place, models } = props;
  const loaded = useLoad(place.workspaceId, () => getChatSetup(place));
  if (loaded.error) return <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  const setup = loaded.data;

  const ask = async (question: string) => {
    const { conversation } = await startConversation(place, question);
    props.onStarted(conversation.id);
  };

  const noSource = setup && setup.dataSources.length === 0;
  const noTables = setup && !noSource && setup.dataSources.every((each) => !each.allowedTables);
  const ready = setup && !noSource && !noTables && setup.hasModel;
  const sourceFix = (label: string) =>
    props.manageSources
      ? { fix: props.sourcesLink(label) }
      : { who: words.setup.askAdmin as string };

  return (
    <Page title={words.newConversation} help={words.help}>
      {!setup ? <Loading /> : null}
      {noSource ? (
        <Missing text={words.setup.noSource} {...sourceFix(words.setup.connect)} />
      ) : null}
      {noTables ? (
        <Missing text={words.setup.noTables} {...sourceFix(words.setup.chooseTables)} />
      ) : null}
      {setup && !setup.hasModel ? (
        <Missing
          text={words.setup.noModel}
          {...(models.manage
            ? {
                fix: (
                  <Button asChild variant="outline" className="justify-self-start text-foreground">
                    <a href={`/o/${place.organizationId}/models`}>{words.setup.setModel}</a>
                  </Button>
                ),
              }
            : { who: fill(words.setup.askOwners, { names: names(models.contacts) }) })}
        />
      ) : null}
      {ready ? (
        <>
          {setup.dataSources.some((source) => source.sample && source.allowedTables) ? (
            <Notice>
              <p>{t.dataSources.sample.madeUp}</p>
            </Notice>
          ) : null}
          <Composer onSend={ask} />
          <Suggestions setup={setup} onAsk={ask} />
        </>
      ) : null}
    </Page>
  );
}
