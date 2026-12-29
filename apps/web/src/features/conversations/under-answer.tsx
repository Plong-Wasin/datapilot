// What stands under an answer: the definitions it used, the proposals the run made, a way to put
// a definition right, whether the answer was right, and a right one's query kept as an example.
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/field';
import { LoadFailure } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import type { Access, Place as KnowledgePlace } from '../knowledge/api';
import type { Nav } from '../knowledge/nav';
import { Flag, useNotUsed, useTrust, versionState } from '../knowledge/parts';
import { conversationsApi, type Place, type Run } from './api';
import { Correct, type Example, type Saved } from './correct';
import { Feedback } from './feedback';

/** Where definitions lead, and what the reader may do with them in this workspace. */
export type Knowledge = { nav: Nav; access: Access };

/** What is being written: a version of an item, or a new one. */
type Open = { itemId: string; at: KnowledgePlace; access: Access } | { example: Example } | 'new';

export function UnderAnswer({
  place,
  run,
  knowledge,
  onAskAgain,
}: {
  place: Place;
  run: Run;
  knowledge: Knowledge;
  onAskAgain?: () => void;
}) {
  const { t } = useI18n();
  const words = t.conversations.used;
  const k = t.knowledge;
  const trust = useTrust();
  const notUsed = useNotUsed();
  const { nav, access } = knowledge;
  const loaded = useLoad(`used/${run.id}`, () =>
    call(conversationsApi(place).runs({ runId: run.id }).knowledge.get()),
  );
  const [open, setOpen] = useState<Open>();
  const [saved, setSaved] = useState<Saved>();
  const list = useRef<HTMLUListElement>(null);
  const [picked, setPicked] = useState<string>();
  const examples = t.conversations.example;
  const found = loaded.data;

  // What applies to the whole organization is written where its owners and admins write.
  const scopeOf = (item: { workspaceId: string | null }) =>
    item.workspaceId
      ? { at: place as KnowledgePlace, access }
      : {
          at: { organizationId: place.organizationId } as KnowledgePlace,
          access: {
            write: access.organization,
            approve: access.organization,
            organization: access.organization,
          },
        };

  const correct = (item: { itemId: string; workspaceId: string | null }) => {
    setSaved(undefined);
    setOpen({ itemId: item.itemId, ...scopeOf(item) });
  };
  /** From “the wrong definition”: the one there is, else the list to choose from, else a new one. */
  function fromFeedback() {
    const [only, more] = found?.used.filter((each) => !each.deprecated) ?? [];
    if (only && !more && scopeOf(only).access.write) correct(only);
    else if (only) list.current?.querySelector('button')?.focus();
    else setOpen('new');
  }

  const newer =
    saved === 'approved' ||
    found?.used.some((each) => each.changed && !each.deprecated) ||
    found?.proposals.some((each) => each.status === 'approved');
  // An answer's words come from this workspace's data. They go along only to an item that stays
  // in it: a new one may still be written for the whole organization.
  const editing = open && open !== 'new' && 'itemId' in open ? open : undefined;
  const keeping = open && open !== 'new' && 'example' in open ? open.example : undefined;
  const inWorkspace = keeping || (editing && 'workspaceId' in editing.at);
  const evidence = [
    fill(words.evidenceQuestion, { question: run.question }),
    ...(inWorkspace && found?.statement
      ? [fill(words.evidenceAnswer, { statement: found.statement })]
      : []),
  ].join('\n');

  const queries = found && !found.example && access.write ? found.queries : [];
  const chosen = queries.find((each) => each.executionId === picked) ?? queries[0];
  const step =
    chosen && !keeping ? (
      <div className="grid min-w-0 justify-items-start gap-2">
        {queries.length > 1 ? (
          <Select
            className="w-full max-w-md"
            label={examples.which}
            value={chosen.executionId}
            onChange={(event) => setPicked(event.target.value)}
          >
            {queries.map((each, index) => (
              <option key={each.executionId} value={each.executionId}>
                {each.title ??
                  fill(examples.numbered, {
                    number: String(index + 1),
                    tables: each.tables.map((at) => `${at.schema}.${at.table}`).join(', '),
                  })}
              </option>
            ))}
          </Select>
        ) : null}
        <Button
          variant="outline"
          aria-describedby={`example-${run.id}`}
          onClick={() => {
            setSaved(undefined);
            const { title, ...query } = chosen;
            setOpen({ example: { ...query, runId: run.id, question: run.question } });
          }}
        >
          {examples.title}
        </Button>
        <p id={`example-${run.id}`} className="max-w-prose text-sm text-muted-foreground">
          {examples.help}
        </p>
      </div>
    ) : null;

  const form = open ? (
    <Correct
      key={editing?.itemId ?? keeping?.executionId ?? 'new'}
      place={editing?.at ?? place}
      itemId={editing?.itemId}
      example={keeping}
      access={editing?.access ?? access}
      nav={nav}
      evidence={evidence}
      onCancel={() => setOpen(undefined)}
      onSaved={(result) => {
        setOpen(undefined);
        // A kept example is said by what the run now holds.
        if (!keeping) setSaved(result);
        void loaded.reload();
      }}
    />
  ) : null;

  return (
    <div className="grid min-w-0 gap-4 border-t border-border pt-4">
      {loaded.error ? (
        <LoadFailure error={loaded.error} onRetry={() => void loaded.reload()} />
      ) : null}
      {found && !run.askedBack ? (
        <section aria-label={words.title} className="grid min-w-0 gap-2">
          {found.used.length > 0 ? (
            <>
              <h3 className="font-semibold">{words.title}</h3>
              <ul ref={list} className="grid gap-3">
                {found.used.map((each) => (
                  <li
                    key={each.versionId}
                    className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1"
                  >
                    <div className="grid min-w-0 flex-1 basis-48">
                      <span className="[overflow-wrap:anywhere]">
                        {nav.link(
                          { screen: 'item', place: scopeOf(each).at, itemId: each.itemId },
                          each.title,
                        )}
                      </span>
                      <p className="text-sm text-muted-foreground">
                        {trust(each.approvedByName, each.approvedAt as unknown as string | null)}
                      </p>
                      {each.notUsed ? <Flag>{notUsed(each.notUsed)}</Flag> : null}
                      {each.changed ? (
                        <Flag>{each.deprecated ? words.deprecated : words.changed}</Flag>
                      ) : null}
                    </div>
                    {each.deprecated ? null : scopeOf(each).access.write ? (
                      <Button variant="outline" onClick={() => correct(each)}>
                        {words.correct}
                      </Button>
                    ) : (
                      <p className="text-sm">{words.organizationOnly}</p>
                    )}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {found.unseen > 0 ? <p className="text-muted-foreground">{words.unseen}</p> : null}
          {found.used.length === 0 && found.unseen === 0 ? (
            <>
              <p className="text-muted-foreground">{words.none}</p>
              <Button
                variant="outline"
                className="justify-self-start"
                onClick={() => {
                  setSaved(undefined);
                  setOpen('new');
                }}
              >
                {words.teach}
              </Button>
            </>
          ) : null}
        </section>
      ) : null}
      {open && !keeping ? form : null}
      {saved ? (
        <p role="status" className="font-medium">
          {saved === 'approved' ? words.approved : words.sent}
        </p>
      ) : null}
      {found && found.proposals.length > 0 ? (
        <section aria-label={words.proposals} className="grid min-w-0 gap-1">
          {found.proposals.map((each) => (
            <p key={each.versionId} className="[overflow-wrap:anywhere]">
              {fill(words.proposed, { title: each.title })}{' '}
              {each.status !== 'pending' ? (
                <>
                  <span className="text-muted-foreground">{k.states[versionState(each)]}</span>{' '}
                  {nav.link({ screen: 'item', place, itemId: each.itemId }, k.pendingOpen)}
                </>
              ) : access.approve ? (
                nav.link({ screen: 'review', place }, words.review)
              ) : (
                <span className="text-muted-foreground">{k.review.waits}</span>
              )}
            </p>
          ))}
        </section>
      ) : null}
      {newer && onAskAgain ? (
        <Button className="justify-self-start" onClick={onAskAgain}>
          {words.askNew}
        </Button>
      ) : null}
      {run.askedBack ? null : (
        <Feedback place={place} runId={run.id} onWrongDefinition={fromFeedback} whenRight={step} />
      )}
      {found?.example ? (
        <div className="grid justify-items-start gap-1">
          <p role="status" className="font-medium">
            {found.example.status === 'pending'
              ? examples.sent
              : found.example.status === 'approved' || found.example.status === 'superseded'
                ? examples.kept
                : `${examples.other}: ${k.states[found.example.status]}`}
          </p>
          {nav.link({ screen: 'item', place, itemId: found.example.itemId }, examples.open)}
        </div>
      ) : null}
      {keeping ? form : null}
    </div>
  );
}
