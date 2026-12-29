// Correcting a definition, or teaching a new one, under the answer that showed the need. The
// question goes along as evidence, as the member leaves it, and the answer's words where they may.
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { LoadFailure, Loading } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import {
  type Access,
  currentVersion,
  getItem,
  itemApi,
  knowledgeApi,
  type Place,
  readOf,
} from '../knowledge/api';
import { contentOf, type Draft, draftOf, emptyDraft, isSource } from '../knowledge/draft';
import { useRefusal } from '../knowledge/editor';
import { type Action, KnowledgeForm } from '../knowledge/form';
import type { Nav } from '../knowledge/nav';

/** The most the evidence note of a version holds. */
const NOTE = 2000;

export type Saved = 'approved' | 'sent';

export function Correct(props: {
  /** Where the item is, or for a new one the workspace of the conversation. */
  place: Place;
  /** Absent to teach a new one. */
  itemId?: string;
  access: Access;
  nav: Nav;
  evidence: string;
  onSaved: (saved: Saved) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const words = t.conversations.used;
  const k = t.knowledge;
  const { place, itemId, access } = props;
  const [note, setNote] = useState(() => props.evidence.slice(0, NOTE));
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const read = useRef<ReturnType<typeof readOf>>(null);
  const refusal = useRefusal(
    props.nav,
    itemId
      ? {
          itemId,
          onRead: (now) => {
            read.current = readOf(now);
          },
        }
      : undefined,
  );
  const loaded = useLoad(`correct/${itemId}`, async () => (itemId ? getItem(place, itemId) : null));

  useEffect(() => heading.current?.focus(), []);

  const item = loaded.data;
  const current = item ? currentVersion(item) : undefined;
  const actions: Action[] = access.approve
    ? [
        { label: k.saveApprove, save: 'approve' },
        { label: k.submit, save: 'submit' },
      ]
    : [{ label: k.submit, save: 'submit' }];
  const placeFor = (draft: Draft): Place =>
    draft.where === 'organization' ? { organizationId: place.organizationId } : place;

  async function send(draft: Draft, save: Action['save']) {
    const content = { ...contentOf(draft), evidence: { note } };
    if (itemId && item) {
      await call(
        itemApi(place, itemId).versions.post({
          ...content,
          save,
          read: read.current ?? readOf(item),
        }),
      );
    } else {
      await call(
        knowledgeApi(placeFor(draft)).post({
          ...content,
          type: draft.type,
          ...(isSource(draft.where) && { dataSourceId: draft.where }),
          save,
        }),
      );
    }
    props.onSaved(save === 'approve' ? 'approved' : 'sent');
  }

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="grid min-w-0 gap-4 rounded-md border border-border p-4"
    >
      <h3
        ref={heading}
        id={`${id}-title`}
        tabIndex={-1}
        className="font-semibold outline-none [overflow-wrap:anywhere]"
      >
        {itemId ? fill(words.correctTitle, { title: current?.title ?? '' }) : words.teachTitle}
      </h3>
      {loaded.error ? (
        <LoadFailure error={loaded.error} onRetry={() => void loaded.reload()} />
      ) : loaded.data === undefined ? (
        <Loading />
      ) : (
        <>
          <div className="grid min-w-0 gap-1">
            <label htmlFor={id} className="font-medium">
              {words.evidence}
            </label>
            <textarea
              id={id}
              aria-describedby={`${id}-hint`}
              maxLength={NOTE}
              className="min-h-24 w-full min-w-0 rounded-md border border-input bg-surface px-3 py-2"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
            <p id={`${id}-hint`} className="text-sm opacity-80">
              {words.evidenceHint}
            </p>
          </div>
          <KnowledgeForm
            choose={!itemId}
            place={place}
            access={access}
            initial={
              item && current
                ? draftOf(
                    item.type,
                    item.dataSourceId ?? (item.workspaceId ? 'workspace' : 'organization'),
                    current,
                  )
                : emptyDraft('workspace')
            }
            actions={actions}
            help={access.approve ? k.saveHelpApprover : k.saveHelpWriter}
            send={send}
            refusal={(error, draft, save, close) =>
              refusal(itemId ? place : placeFor(draft))(error, draft, save, close)
            }
          />
        </>
      )}
      <Button variant="ghost" className="justify-self-start" onClick={props.onCancel}>
        {t.app.cancel}
      </Button>
    </section>
  );
}
