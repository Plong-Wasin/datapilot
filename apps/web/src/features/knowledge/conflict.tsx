// Two definitions of one name: what is there beside what was written, and the ways out.
import { Button } from '@/components/ui/button';
import { ErrorText, Loading } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import {
  currentVersion,
  getItem,
  type Item,
  itemApi,
  type Place,
  readOf,
  type Version,
} from './api';
import { Difference } from './difference';
import { contentOf, type Draft } from './draft';
import type { Nav } from './nav';

function Theirs(props: {
  place: Place;
  itemId: string;
  draft: Draft;
  save: 'draft' | 'submit' | 'approve';
  nav: Nav;
}) {
  const t = useI18n().t.knowledge;
  const { busy, error, run } = useAction();
  const loaded = useLoad(`conflict/${props.itemId}`, () => getItem(props.place, props.itemId));
  if (loaded.error) return <ErrorText error={loaded.error} />;
  const drafts = loaded.data?.versions.filter(
    (version) => version.origin === 'person' && version.status === 'draft',
  );
  const own = drafts?.find((version) => version.mine);
  const other = drafts?.find((version) => !version.mine);
  /** What the change starts from: the person's own draft, else what stands for the item. */
  const theirs = own ?? (loaded.data && currentVersion(loaded.data));
  if (!loaded.data || !theirs) return <Loading />;

  // Only what was written again changes: a field left empty keeps what the other one has.
  const written = contentOf(props.draft);
  const named = theirs.references.filter((each) => !each.fromSql);
  const known = new Set(named.map((each) => JSON.stringify(each)));
  const content = {
    ...written,
    title: theirs.title,
    details: { ...(theirs.details as typeof written.details), ...written.details },
    references: [
      ...named,
      ...written.references.filter((each) => !known.has(JSON.stringify(each))),
    ],
    evidence: theirs.evidence as typeof written.evidence,
    reason: theirs.reason ?? undefined,
    impact: theirs.impact ?? undefined,
  };
  const mine = {
    ...theirs,
    title: content.title,
    body: content.body,
    details: content.details,
    references: content.references,
  } as Version;
  const to = { screen: 'item', place: props.place, itemId: props.itemId } as const;

  return (
    <>
      {own ? <p className="font-medium">{t.draft.own}</p> : null}
      {other ? (
        <p className="font-medium [overflow-wrap:anywhere]">
          {fill(t.draft.theirs, { name: other.authorName ?? t.someone })}
        </p>
      ) : null}
      <Difference
        before={theirs}
        after={mine}
        beforeLabel={own ? t.conflict.myDraft : t.conflict.theirs}
        afterLabel={t.conflict.mine}
        every={{
          type: loaded.data.type,
          changed: t.difference.replaced,
          unchanged: t.difference.kept,
        }}
      />
      <ErrorText error={error} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              try {
                await call(
                  itemApi(props.place, props.itemId).versions.post({
                    ...content,
                    save: props.save,
                    read: readOf(loaded.data as Item),
                  }),
                );
              } catch (refused) {
                // What is there now takes the place of what was shown.
                await loaded.reload();
                throw refused;
              }
              props.nav.go(to);
            })
          }
        >
          {t.conflict.useExisting}
        </Button>
        {props.nav.link(to, t.conflict.open, 'outline')}
      </div>
    </>
  );
}

/**
 * A save refused because the item changed while it was written: what is there now beside what
 * was typed, which stays in the form. Saving again is then about what is shown here.
 */
export function Moved(props: {
  place: Place;
  itemId: string;
  draft: Draft;
  onRead: (item: Item) => void;
}) {
  const t = useI18n().t.knowledge.moved;
  const loaded = useLoad(`moved/${props.itemId}`, async () => {
    const item = await getItem(props.place, props.itemId);
    props.onRead(item);
    return item;
  });
  if (loaded.error) return <ErrorText error={loaded.error} />;
  const item = loaded.data;
  const there =
    item &&
    (item.versions.find(
      (version) =>
        version.origin === 'person' && (version.status === 'draft' || version.status === 'pending'),
    ) ??
      currentVersion(item));
  if (!there) return <Loading />;
  const written = contentOf(props.draft);
  return (
    <section role="alert" className="grid min-w-0 gap-3 rounded-md border border-destructive p-4">
      <p className="max-w-prose">{t.help}</p>
      <Difference
        before={there}
        after={{ ...there, ...written } as Version}
        beforeLabel={t.there}
        afterLabel={t.mine}
      />
    </section>
  );
}

export function Conflict(props: {
  place: Place;
  /** Absent when the other item is one the person cannot see. */
  itemId?: string;
  draft: Draft;
  save: 'draft' | 'submit' | 'approve';
  nav: Nav;
  onRename: () => void;
}) {
  const t = useI18n().t.knowledge.conflict;
  return (
    <section
      role="alert"
      aria-label={t.title}
      className="grid min-w-0 gap-3 rounded-md border border-destructive p-4"
    >
      <h2 className="text-lg font-semibold">{t.title}</h2>
      <p className="max-w-prose">{props.itemId ? t.help : t.hidden}</p>
      {props.itemId ? <Theirs {...props} itemId={props.itemId} /> : null}
      <Button variant="ghost" className="justify-self-start" onClick={props.onRename}>
        {t.rename}
      </Button>
    </section>
  );
}
