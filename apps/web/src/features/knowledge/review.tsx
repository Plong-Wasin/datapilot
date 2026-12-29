// The review queue: one proposal at a time, what it would change, why, and the decision.
import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/confirm';
import {
  Empty,
  ErrorText,
  LoadFailure,
  Loading,
  NoPermission,
  Page,
  Rows,
} from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { ApiError, call } from '@/lib/api';
import { focusHeading } from '@/lib/navigation';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import {
  type Access,
  getItem,
  type Item,
  itemApi,
  listItems,
  type Place,
  type Version,
} from './api';
import { ContentView } from './content-view';
import { Difference } from './difference';
import { contentOf, draftOf } from './draft';
import { FeedbackList } from './feedback';
import { KnowledgeForm } from './form';
import { waitingHere } from './list';
import type { Nav } from './nav';
import { backLink, useAuthor, useWhere } from './parts';

function Said({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <h3 className="font-semibold">{title}</h3>
      <div className="max-w-prose [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

function Grounds({ version }: { version: Version }) {
  const t = useI18n().t.knowledge.review;
  const evidence = version.evidence as {
    note?: string;
    tables?: { schema: string; table: string }[];
    queryExecutionIds?: string[];
  };
  const queries = evidence.queryExecutionIds?.length ?? 0;
  const tables = evidence.tables ?? [];
  return (
    <>
      {version.impact ? <Said title={t.impact}>{version.impact}</Said> : null}
      <Said title={t.evidence}>
        {version.reason ? <p>{version.reason}</p> : null}
        {evidence.note ? <p>{evidence.note}</p> : null}
        {tables.length > 0 ? (
          <p className="font-mono text-sm">
            {tables.map((each) => `${each.schema}.${each.table}`).join(', ')}
          </p>
        ) : null}
        {queries > 0 ? <p>{fill(t.queries, { count: String(queries) })}</p> : null}
        {!version.reason && !evidence.note && tables.length === 0 && queries === 0 ? (
          <p className="text-muted-foreground">{t.noEvidence}</p>
        ) : null}
      </Said>
      {version.confidence ? (
        <p className="text-muted-foreground">
          {fill(t.confidence, { level: t.levels[version.confidence] })}
        </p>
      ) : null}
    </>
  );
}

function Proposal(props: {
  place: Place;
  access: Access;
  item: Item;
  version: Version;
  onDecided: () => Promise<void>;
  onReread: () => Promise<void>;
  /** Where the reader goes once it is decided. */
  afterDecision: () => void;
}) {
  const { t } = useI18n();
  const k = t.knowledge;
  const r = k.review;
  const where = useWhere();
  const author = useAuthor();
  const { place, access, item, version } = props;
  const { busy, error, run } = useAction();
  const [mode, setMode] = useState<'read' | 'edit' | 'back'>('read');
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);
  const approved = item.versions.find((each) => each.id === item.approvedVersionId);
  const api = itemApi(place, item.id).versions({ versionId: version.id });

  const decide = (action: () => Promise<unknown>) =>
    run(async () => {
      await action();
      await props.onDecided();
      props.afterDecision();
    });
  const approve = (edit?: ReturnType<typeof contentOf>) =>
    call(api.approve.post({ approvedVersionId: item.approvedVersionId, edit }));
  const source = item.dataSourceId ? item.sourceNames[item.dataSourceId] : undefined;
  const moved = error instanceof ApiError && error.code === 'KNOWLEDGE_MOVED';
  /** What is there now, beside what the reviewer wrote, after an edit was refused. */
  const nowThere = (written: ReturnType<typeof contentOf>) => (
    <section role="alert" className="grid min-w-0 gap-3 rounded-md border border-destructive p-4">
      <p className="max-w-prose">{k.moved.help}</p>
      <Difference
        before={version}
        after={{ ...version, ...written } as Version}
        beforeLabel={k.moved.there}
        afterLabel={k.moved.mine}
      />
    </section>
  );

  return (
    <article className="grid min-w-0 gap-5">
      <header className="grid gap-1">
        <h2 className="text-xl font-semibold [overflow-wrap:anywhere]">{version.title}</h2>
        <p className="flex flex-wrap gap-x-4 text-muted-foreground">
          <span>{approved ? r.change : r.newItem}</span>
          <span>{k.types[item.type]}</span>
          <span>{where(item, source)}</span>
        </p>
        <p className="text-sm text-muted-foreground">{author(version)}</p>
      </header>
      {mode === 'edit' ? (
        <KnowledgeForm
          place={place}
          access={access}
          initial={draftOf(
            item.type,
            item.dataSourceId ?? (item.workspaceId ? 'workspace' : 'organization'),
            version,
          )}
          actions={[{ label: k.approveWithEdit, save: 'approve' }]}
          send={async (draft) => {
            try {
              await approve(contentOf(draft));
            } catch (refused) {
              // What is there now takes the place of what was read, under the same form.
              if (refused instanceof ApiError && refused.status === 409) await props.onReread();
              throw refused;
            }
            await props.onDecided();
            props.afterDecision();
          }}
          refusal={(refused, draft) =>
            refused.code === 'KNOWLEDGE_MOVED' ? nowThere(contentOf(draft)) : undefined
          }
        />
      ) : approved ? (
        <Difference
          before={approved}
          after={version}
          beforeLabel={k.difference.before}
          afterLabel={k.difference.after}
          every={{
            type: item.type,
            changed: k.difference.changed,
            unchanged: k.difference.unchanged,
          }}
        />
      ) : (
        // A reason that is also the meaning is said once, with what it rests on.
        <ContentView version={version} withoutBody={version.body === version.reason} />
      )}
      <Grounds version={version} />
      <ErrorText error={error} />
      {moved ? (
        <Button
          variant="outline"
          className="justify-self-start"
          onClick={() => void props.onReread()}
        >
          {r.reload}
        </Button>
      ) : null}
      {!access.approve ? (
        <p className="font-medium">{place.workspaceId ? r.waits : r.waitsOrganization}</p>
      ) : mode === 'back' ? (
        <div className="grid gap-2">
          <label className="grid gap-1 font-medium">
            {r.note}
            <textarea
              // biome-ignore lint/a11y/noAutofocus: opened by the button that asks for it.
              autoFocus
              maxLength={2000}
              className="min-h-24 rounded-md border border-input bg-surface px-3 py-2 font-normal"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          {missing ? (
            <p role="alert" className="text-sm text-destructive">
              {r.noteNeeded}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={busy}
              onClick={() => {
                if (!note.trim()) return setMissing(true);
                void decide(() => call(api.reject.post({ note })));
              }}
            >
              {r.sendBack}
            </Button>
            <Button variant="outline" onClick={() => setMode('read')}>
              {t.app.cancel}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-start gap-2 border-t border-border pt-4">
          {mode === 'read' ? (
            <Button disabled={busy} onClick={() => void decide(() => approve())}>
              {r.approve}
            </Button>
          ) : null}
          <Button variant="outline" onClick={() => setMode(mode === 'edit' ? 'read' : 'edit')}>
            {mode === 'edit' ? r.stopEditing : r.editFirst}
          </Button>
          <Button variant="outline" onClick={() => setMode('back')}>
            {r.sendBack}
          </Button>
          <Confirm
            label={r.reject}
            consequence={r.rejectConsequence}
            confirmLabel={r.rejectConfirm}
            disabled={busy}
            onConfirm={() => decide(() => call(api.reject.post({})))}
          />
        </div>
      )}
    </article>
  );
}

/** The versions of one item that wait, each with its decision; or only the one named. */
export function Proposals(props: {
  place: Place;
  access: Access;
  itemId: string;
  versionId?: string;
  onDecided: () => Promise<void>;
  afterDecision?: () => void;
}) {
  const loaded = useLoad(`review/${props.itemId}`, () => getItem(props.place, props.itemId));
  if (loaded.error) {
    return <LoadFailure error={loaded.error} onRetry={() => void loaded.reload()} />;
  }
  const item = loaded.data;
  if (!item) return <Loading />;
  const reread = async () => {
    await loaded.reload();
    await props.onDecided();
  };
  return (
    <div className="grid gap-10">
      {item.versions
        .filter(
          (version) =>
            version.status === 'pending' && (!props.versionId || version.id === props.versionId),
        )
        .map((version) => (
          <Proposal
            // One waits from people and one from AI: a replacement keeps what was typed over it.
            key={version.origin}
            place={props.place}
            access={props.access}
            item={item}
            version={version}
            onDecided={reread}
            onReread={reread}
            afterDecision={props.afterDecision ?? focusHeading}
          />
        ))}
    </div>
  );
}

export function ReviewQueue({
  place,
  access,
  nav,
  selected,
  discovery,
}: {
  place: Place;
  access: Access;
  nav: Nav;
  /** The item to open. Without it a phone shows the queue, and a wide screen the first too. */
  selected?: string;
  /** The place of the button that starts a discovery. */
  discovery?: ReactNode;
}) {
  const k = useI18n().t.knowledge;
  const r = k.review;
  const author = useAuthor();
  const loaded = useLoad(`queue/${place.organizationId}/${place.workspaceId}`, () =>
    listItems(place),
  );
  if (!access.write) return <NoPermission />;
  if (loaded.error) {
    return <LoadFailure error={loaded.error} onRetry={() => void loaded.reload()} />;
  }
  const queue = loaded.data && waitingHere(loaded.data, place);
  const picked = queue?.find((entry) => entry.id === selected);
  const open = picked ?? queue?.[0];
  // On a phone one of the two is a page: the queue, or the change it led to.
  const queueOnly = picked ? 'hidden md:block' : '';
  const list = backLink(nav, { screen: 'list', place }, k.back);

  return (
    <Page
      title={place.workspaceId ? r.title : r.organizationTitle}
      help={r.help}
      back={
        picked ? (
          <>
            <span className="md:hidden">
              {backLink(nav, { screen: 'review', place }, r.backToList)}
            </span>
            <span className="hidden md:inline">{list}</span>
          </>
        ) : (
          list
        )
      }
    >
      <div className="grid min-w-0 gap-6">
        {discovery ? <div className={queueOnly}>{discovery}</div> : null}
        {!queue ? (
          <Loading />
        ) : !open ? (
          <Empty>{r.none}</Empty>
        ) : (
          <>
            <nav aria-label={r.list} className={queueOnly}>
              <Rows>
                {queue.map((entry) => (
                  <li key={entry.id} className={entry.id === open.id ? 'md:bg-muted' : undefined}>
                    {nav.link(
                      { screen: 'review', place, itemId: entry.id },
                      <>
                        <span className="font-semibold [overflow-wrap:anywhere]">
                          {entry.openVersion?.title}
                        </span>
                        <span className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                          {entry.approvedVersionId ? r.change : r.newItem}
                          {' · '}
                          {entry.openVersion ? author(entry.openVersion) : null}
                        </span>
                      </>,
                      'row',
                    )}
                  </li>
                ))}
              </Rows>
            </nav>
            <div data-change className={picked ? 'min-w-0' : 'hidden min-w-0 md:block'}>
              <Proposals
                key={open.id}
                place={place}
                access={access}
                itemId={open.id}
                onDecided={loaded.reload}
              />
            </div>
          </>
        )}
        {access.approve && place.workspaceId ? (
          <div className={queueOnly}>
            <FeedbackList place={place} access={access} nav={nav} />
          </div>
        ) : null}
      </div>
    </Page>
  );
}
