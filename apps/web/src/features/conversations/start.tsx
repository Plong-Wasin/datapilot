// Where a new conversation begins: the box and suggested questions, or, when nothing can be
// answered yet, what is missing and who can fix it.
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorText, LoadFailure, Loading, Notice, Page } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { useLoad } from '@/lib/use-load';
import { type ConversationSetup, getConversationSetup, type Place, startConversation } from './api';
import { Composer } from './composer';
import { ExampleQuestions } from './example-questions';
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
  const words = t.conversations;
  const { place, models } = props;
  const loaded = useLoad(place.workspaceId, () => getConversationSetup(place));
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
          {...(models.href
            ? {
                fix: (
                  <Button asChild variant="outline" className="justify-self-start text-foreground">
                    <a href={models.href}>{words.setup.setModel}</a>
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
          <ExampleQuestions setup={setup} onAsk={ask} />
        </>
      ) : null}
    </Page>
  );
}
