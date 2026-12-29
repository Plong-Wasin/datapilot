// Two definitions of one name: what is there beside what was written, and the ways out.
import { Button } from '@/components/ui/button';
import { ErrorText, Loading } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { currentVersion, getItem, itemApi, type Place, type Version } from './api';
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
  const theirs = loaded.data && currentVersion(loaded.data);
  if (!loaded.data || !theirs) return <Loading />;

  // Only what was written again changes: a field left empty keeps what the other one has.
  const written = contentOf(props.draft);
  const known = new Set(theirs.references.map((each) => JSON.stringify(each)));
  const content = {
    ...written,
    title: theirs.title,
    details: { ...(theirs.details as typeof written.details), ...written.details },
    references: [
      ...theirs.references,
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
      <Difference
        before={theirs}
        after={mine}
        beforeLabel={t.conflict.theirs}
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
              await call(
                itemApi(props.place, props.itemId).versions.post({ ...content, save: props.save }),
              );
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
