import { Pencil } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/confirm';
import { Field } from '@/components/ui/field';
import { ErrorText, Heading, LoadFailure, Loading } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { knowledgeAccess } from '../knowledge/api';
import {
  askQuestion,
  cancelRun,
  deleteConversation,
  getConversation,
  isActive,
  type Place,
  renameConversation,
} from './api';
import { Composer } from './composer';
import { type ModelHelp, RunView } from './run-view';
import type { Knowledge } from './under-answer';
import { useFollowBottom } from './use-follow-bottom';
import { NO_PROGRESS, useRunEvents } from './use-run-events';

/** A reader who may write in the workspace, and is led there by plain links. */
const WRITER: Knowledge = {
  access: knowledgeAccess('member', 'analyst', true),
  nav: {
    go: () => {},
    link: (to, children) => (
      <a
        className="inline-flex min-h-11 items-center text-primary underline"
        href={`/o/${to.place.organizationId}${to.place.workspaceId ? `/w/${to.place.workspaceId}` : ''}/knowledge/${to.itemId ?? ''}`}
      >
        {children}
      </a>
    ),
  },
};

/** How many questions a long conversation opens with, and each "show earlier" adds. */
export const SHOWN_RUNS = 10;

function Title({
  title,
  onRename,
  onDelete,
}: {
  title: string;
  onRename: (title: string) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const { t } = useI18n();
  const words = t.conversations;
  const [editing, setEditing] = useState<string>();
  const action = useAction();
  return (
    <header className="grid gap-2">
      {editing === undefined ? (
        <>
          <Heading>{title}</Heading>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={() => setEditing(title)}>
              <Pencil aria-hidden />
              {words.rename}
            </Button>
            <Confirm
              label={words.delete}
              consequence={words.deleteConsequence}
              confirmLabel={words.deleteConfirm}
              disabled={action.busy}
              onConfirm={() => action.run(onDelete)}
            />
          </div>
        </>
      ) : (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!editing.trim()) return;
            void action.run(async () => {
              await onRename(editing);
              setEditing(undefined);
            });
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setEditing(undefined);
          }}
        >
          <Field
            label={words.name}
            value={editing}
            maxLength={80}
            autoFocus
            onChange={(event) => setEditing(event.target.value)}
          />
          <div className="flex gap-2">
            <Button type="submit" disabled={action.busy || !editing.trim()}>
              {t.app.save}
            </Button>
            <Button variant="outline" onClick={() => setEditing(undefined)}>
              {t.app.cancel}
            </Button>
          </div>
        </form>
      )}
      <ErrorText error={action.error} />
    </header>
  );
}

/** One conversation: its questions and answers, and the box for the next one. */
export function Thread({
  place,
  conversationId,
  models,
  onChanged,
  onDeleted,
  newConversation,
  knowledge = WRITER,
}: {
  place: Place;
  conversationId: string;
  models: ModelHelp;
  /** The list of conversations is out of date. */
  onChanged: () => void;
  onDeleted: () => void;
  /** The way to a new conversation, for when this one cannot go on. */
  newConversation: ReactNode;
  knowledge?: Knowledge;
}) {
  const [shown, setShown] = useState(SHOWN_RUNS);
  const [draft, setDraft] = useState<{ text: string }>();
  const list = useRef<HTMLOListElement>(null);
  const { t } = useI18n();
  const loaded = useLoad(conversationId, () => getConversation(place, conversationId));
  const runs = loaded.data?.runs ?? [];
  const last = runs.at(-1);
  const active = isActive(last) ? last : undefined;
  const events = useRunEvents(place, active?.id, () => void loaded.reload());
  const content = useRef<HTMLDivElement>(null);
  const toEnd = useFollowBottom(content, loaded.data !== undefined);

  const reload = useRef(loaded.reload);
  reload.current = loaded.reload;

  // Its events are over but it still reads as running: the read at the end failed, or was early.
  const stuck = active !== undefined && events.over;
  useEffect(() => {
    if (!stuck) return;
    const timer = setInterval(() => void reload.current(), 2000);
    return () => clearInterval(timer);
  }, [stuck]);

  // Back from sleep or a lost network: what happened meanwhile is read again.
  useEffect(() => {
    const again = () => void reload.current();
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, []);

  if (loaded.error) return <LoadFailure error={loaded.error} onRetry={loaded.reload} />;
  if (!loaded.data) return <Loading />;

  async function ask(question: string) {
    try {
      await askQuestion(place, conversationId, question);
    } finally {
      // Refused, too: another tab may have asked, and its run is then shown here.
      await loaded.reload();
    }
    toEnd();
    onChanged();
  }

  return (
    <div ref={content} className="grid min-w-0 content-start gap-8">
      <Title
        title={loaded.data.title}
        onRename={async (title) => {
          await renameConversation(place, conversationId, title);
          await loaded.reload();
          onChanged();
        }}
        onDelete={async () => {
          await deleteConversation(place, conversationId);
          onDeleted();
        }}
      />
      {/* Keeps what has the focus clear of the box that stays at the bottom. */}
      {runs.length > shown ? (
        <Button
          variant="outline"
          className="justify-self-center"
          onClick={() => {
            flushSync(() => setShown(shown + SHOWN_RUNS));
            // The button may be gone: the focus goes to the first question it brought.
            list.current?.querySelector('li')?.focus({ preventScroll: true });
          }}
        >
          {t.conversations.showEarlier}
        </Button>
      ) : null}
      <ol ref={list} className="grid min-w-0 gap-10 [&_:focus-visible]:scroll-mb-48">
        {runs.slice(-shown).map((run) => (
          <RunView
            key={run.id}
            place={place}
            run={run}
            models={models}
            progress={run.id === active?.id ? events.progress : NO_PROGRESS}
            connected={run.id === active?.id ? events.connected : true}
            latest={run.id === last?.id}
            onAsk={active ? undefined : ask}
            onEdit={(text) => setDraft({ text })}
            newConversation={newConversation}
            knowledge={knowledge}
          />
        ))}
      </ol>
      <div className="sticky bottom-0 -mb-4 bg-background py-4 md:-mb-10">
        <Composer
          reply={last?.askedBack === true}
          draft={draft}
          onSend={ask}
          onStop={
            active
              ? async () => {
                  await cancelRun(place, active.id);
                  await loaded.reload();
                }
              : undefined
          }
        />
      </div>
    </div>
  );
}
