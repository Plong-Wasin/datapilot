// What stands under an answer: the definitions it used, the proposals the run made, a way to put
// a definition right, and whether the answer was right.
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { LoadFailure } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import type { Access, Place as KnowledgePlace } from '../knowledge/api';
import type { Nav } from '../knowledge/nav';
import { Flag, useTrust } from '../knowledge/parts';
import { Proposals } from '../knowledge/review';
import { conversationsApi, type Place, type Run } from './api';
import { Correct, type Saved } from './correct';
import { Feedback } from './feedback';

/** Where definitions lead, and what the reader may do with them in this workspace. */
export type Knowledge = { nav: Nav; access: Access };

/** What is being written: a version of an item, or a new one. */
type Open = { itemId: string; at: KnowledgePlace; access: Access } | 'new';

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
  const { nav, access } = knowledge;
  const loaded = useLoad(`used/${run.id}`, () =>
    call(conversationsApi(place).runs({ runId: run.id }).knowledge.get()),
  );
  const [open, setOpen] = useState<Open>();
  const [saved, setSaved] = useState<Saved>();
  const list = useRef<HTMLUListElement>(null);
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
  const inWorkspace = open && open !== 'new' && 'workspaceId' in open.at;
  const evidence = [
    fill(words.evidenceQuestion, { question: run.question }),
    ...(inWorkspace && found?.statement
      ? [fill(words.evidenceAnswer, { statement: found.statement })]
      : []),
  ].join('\n');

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
                  <li key={each.versionId} className="grid min-w-0 justify-items-start gap-1">
                    <span className="[overflow-wrap:anywhere]">
                      {nav.link(
                        {
                          screen: 'item',
                          place: scopeOf(each).at,
                          itemId: each.itemId,
                        },
                        each.title,
                      )}
                    </span>
                    <p className="text-sm text-muted-foreground">
                      {k.types[each.type]} ·{' '}
                      {trust(each.approvedByName, each.approvedAt as unknown as string | null)}
                    </p>
                    {each.changed ? (
                      <Flag>{each.deprecated ? words.deprecated : words.changed}</Flag>
                    ) : null}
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
      {open ? (
        <Correct
          key={open === 'new' ? 'new' : open.itemId}
          place={open === 'new' ? place : open.at}
          itemId={open === 'new' ? undefined : open.itemId}
          access={open === 'new' ? access : open.access}
          nav={nav}
          evidence={evidence}
          onCancel={() => setOpen(undefined)}
          onSaved={(result) => {
            setOpen(undefined);
            setSaved(result);
            void loaded.reload();
          }}
        />
      ) : null}
      {saved ? (
        <p role="status" className="font-medium">
          {saved === 'approved' ? words.approved : words.sent}
        </p>
      ) : null}
      {found && found.proposals.length > 0 ? (
        <section aria-label={words.proposals} className="grid min-w-0 gap-3">
          <h3 className="font-semibold">{words.proposals}</h3>
          {found.proposals.map((each) =>
            each.status === 'pending' ? (
              <Proposals
                key={each.versionId}
                place={place}
                access={access}
                itemId={each.itemId}
                versionId={each.versionId}
                onDecided={loaded.reload}
                // The reader stays at the answer they were reading.
                afterDecision={() => {}}
              />
            ) : (
              <p key={each.versionId} className="[overflow-wrap:anywhere]">
                {nav.link({ screen: 'item', place, itemId: each.itemId }, each.title)}{' '}
                <span className="text-muted-foreground">{k.states[each.status]}</span>
              </p>
            ),
          )}
        </section>
      ) : null}
      {newer && onAskAgain ? (
        <Button className="justify-self-start" onClick={onAskAgain}>
          {words.askNew}
        </Button>
      ) : null}
      {run.askedBack ? null : (
        <Feedback place={place} runId={run.id} onWrongDefinition={fromFeedback} />
      )}
    </div>
  );
}
