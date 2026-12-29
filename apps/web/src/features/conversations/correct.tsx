// Correcting a definition, or teaching a new one, under the answer that showed the need. The
// question goes along as evidence, as the member leaves it, and the answer's words where they may.
// The same form keeps the query of a right answer as an example.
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
import { conversationsApi } from './api';

/** The most the evidence note of a version holds. */
const NOTE = 2000;

/** The most a title holds. */
const TITLE = 200;

export type Saved = 'approved' | 'sent';

/** A query of an answer, to be kept as an example. */
export type Example = {
  runId: string;
  question: string;
  executionId: string;
  dataSourceId: string;
  sql: string;
  tables: Draft['tables'];
};

// Comments and quoted names may hold a quote that starts no text value. A time zone and the part
// of a date that `date_trunc` takes are quoted too, and say nothing about anybody. A number of six
// digits or more outside quotes may be a phone or an ID number, unless it is a date.
const TOKENS =
  /--[^\n]*|\/\*[\s\S]*?\*\/|"[^"]*"|\[[^\]]*\]|time\s+zone\s+'[^']*'|'(?:year|quarter|month|week|day|hour|minute)'|('(?:[^']|'')+')|(?<![\w$.])(\d{6,})(?![\w$])/gi;
/** `yyyymm` or `yyyymmdd`, in the Christian or the Buddhist year. */
const DATE = /^(?:19|20|24|25)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])?$/;
const holdsPrivate = (sql: string) =>
  [...sql.matchAll(TOKENS)].some(([, text, number]) => text || (number && !DATE.test(number)));

export function Correct(props: {
  /** Where the item is, or for a new one the workspace of the conversation. */
  place: Place;
  /** Absent to teach a new one. */
  itemId?: string;
  example?: Example;
  access: Access;
  nav: Nav;
  evidence: string;
  onSaved: (saved: Saved) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const words = t.conversations.used;
  const k = t.knowledge;
  const { place, itemId, example, access } = props;
  const [sql, setSql] = useState(example?.sql ?? '');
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
  const drafts = item?.versions.filter(
    (version) => version.origin === 'person' && version.status === 'draft',
  );
  const own = drafts?.find((version) => version.mine);
  const theirs = drafts?.find((version) => !version.mine);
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
    if (example) {
      const { runId, executionId } = example;
      await call(
        conversationsApi(place as Required<Place>)
          .runs({ runId })
          .examples.post({
            ...content,
            type: 'query',
            dataSourceId: draft.where,
            evidence: { note, queryExecutionIds: [executionId] },
            save,
          }),
      );
    } else if (itemId && item) {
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

  const waiting = item?.versions.find(
    (version) => version.origin === 'person' && version.status === 'pending',
  );
  const initial = () => {
    if (item && current) {
      const where = item.dataSourceId ?? (item.workspaceId ? 'workspace' : 'organization');
      return draftOf(item.type, where, own ?? current);
    }
    if (!example) return emptyDraft('workspace');
    const title = example.question.slice(0, TITLE);
    return {
      ...emptyDraft(example.dataSourceId),
      type: 'query' as const,
      title,
      body: title,
      sql: example.sql,
      tables: example.tables,
    };
  };

  const basis = (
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
      {example && holdsPrivate(sql) ? (
        <p role="alert" className="font-medium">
          {t.conversations.example.literals}
        </p>
      ) : null}
    </>
  );

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="grid min-w-0 gap-4 rounded-md border border-border p-4"
      // The form keeps its draft to itself: the SQL, the one field without spelling, is read here.
      onChange={(event) => {
        const field = event.target as HTMLTextAreaElement;
        if (field.getAttribute('spellcheck') === 'false') setSql(field.value);
      }}
    >
      <h3
        ref={heading}
        id={`${id}-title`}
        tabIndex={-1}
        className="font-semibold outline-none [overflow-wrap:anywhere]"
      >
        {example
          ? t.conversations.example.title
          : itemId
            ? fill(words.correctTitle, { title: current?.title ?? '' })
            : words.teachTitle}
      </h3>
      {loaded.error ? (
        <LoadFailure error={loaded.error} onRetry={() => void loaded.reload()} />
      ) : loaded.data === undefined ? (
        <Loading />
      ) : (
        <>
          {waiting && itemId ? (
            <div role="status" className="grid justify-items-start gap-2">
              <p className="font-medium">
                {fill(words.waiting, { name: waiting.authorName ?? '' })}
              </p>
              {props.nav.link({ screen: 'item', place, itemId }, k.pendingOpen)}
            </div>
          ) : null}
          {own ? <p className="font-medium">{k.draft.own}</p> : null}
          {theirs ? (
            <p className="font-medium [overflow-wrap:anywhere]">
              {fill(k.draft.theirs, { name: theirs.authorName ?? k.someone })}
            </p>
          ) : null}
          <KnowledgeForm
            choose={!itemId && !example}
            place={place}
            access={access}
            initial={initial()}
            actions={actions}
            help={access.approve ? k.saveHelpApprover : k.saveHelpWriter}
            beforeActions={basis}
            send={send}
            refusal={(error, draft, save, close) =>
              refusal(itemId || example ? place : placeFor(draft))(error, draft, save, close)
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
