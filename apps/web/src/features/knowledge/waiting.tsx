// What was written before a data source pointed to another database: how much waits for a person
// to say it still holds, and saying so for all of it at once.
import { useState } from 'react';
import { Confirm } from '@/components/ui/confirm';
import { ErrorText, Notice } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call, client } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { type Access, type Entry, listItems, type Place } from './api';
import type { Nav } from './nav';

const movedBy = (entry: Entry, sourceId: string) =>
  entry.state === 'active' && entry.movedSources.some((source) => source.id === sourceId);

/** Why one call leaves this one, as the server picks them: a person has to look at it. */
const leftBecause = (entry: Entry) =>
  entry.hidden
    ? ('hidden' as const)
    : entry.needsReview
      ? ('column' as const)
      : entry.movedSources.length > 1
        ? ('source' as const)
        : undefined;

type Source = Entry['movedSources'][number];

/** The data sources that something waits for, by name. */
export const movedSourcesOf = (entries: Entry[]) => [
  ...new Map(
    entries
      .filter((entry) => entry.state === 'active')
      .flatMap((entry) => entry.movedSources.map((source) => [source.id, source] as const)),
  ).values(),
];

export function Waiting(props: {
  place: Place & { workspaceId: string };
  source: Source;
  entries: Entry[];
  access: Access;
  /** Where the items are listed; left out on that list itself. */
  nav?: Nav;
  onConfirmed: () => Promise<unknown>;
}) {
  const k = useI18n().t.knowledge;
  const c = k.check;
  const { busy, error, run } = useAction();
  const [done, setDone] = useState<number>();
  const { place, source, access } = props;
  const waiting = props.entries.filter((entry) => movedBy(entry, source.id));
  const left = waiting.flatMap((entry) => {
    const why = leftBecause(entry);
    return why ? [{ entry, why }] : [];
  });
  const together = waiting.length - left.length;
  const count = String(together);
  const said =
    done === undefined ? null : (
      <p role="status" className="font-medium">
        {fill(c.done, { count: String(done) })}
      </p>
    );
  if (waiting.length === 0) return said;

  const confirm = () =>
    run(async () => {
      const api = client.api
        .organizations({ organizationId: place.organizationId })
        .workspaces({ workspaceId: place.workspaceId })
        ['data-sources']({ dataSourceId: source.id });
      let answer: { count: number };
      try {
        answer = await call(api.knowledge.confirm.post({ repointedAt: source.repointedAt }));
      } catch (refused) {
        // Read again, so that the next try speaks of what is there now.
        await props.onConfirmed();
        throw refused;
      }
      await props.onConfirmed();
      setDone(answer.count);
    });

  return (
    <div className="grid min-w-0 gap-2">
      {said}
      <Notice>
        <p className="[overflow-wrap:anywhere]">
          {fill(waiting.length === 1 ? c.waitingOne : c.waitingMany, {
            count: String(waiting.length),
            source: source.name,
          })}
        </p>
        {left.map(({ entry, why }) => (
          <p key={entry.id} className="[overflow-wrap:anywhere]">
            {fill(c.left, { name: entry.title, why: c.why[why] })}
          </p>
        ))}
        {access.approve ? null : <p>{k.review.waits}</p>}
        <ErrorText error={error} />
        <div className="flex flex-wrap items-start gap-2 empty:hidden">
          {props.nav?.link({ screen: 'list', place, check: source.id }, c.see, 'outline')}
          {access.approve && together > 0 ? (
            <Confirm
              trigger="outline"
              calm
              label={fill(c.all, { count })}
              consequence={fill(c.allConsequence, { count, source: source.name })}
              confirmLabel={c.allConfirm}
              disabled={busy}
              onConfirm={confirm}
            />
          ) : null}
        </div>
      </Notice>
    </div>
  );
}

/** For a data source's own page, which knows nothing else of its knowledge. */
export function SourceCheck({
  place,
  dataSourceId,
  access,
  nav,
}: {
  place: Place & { workspaceId: string };
  dataSourceId: string;
  access: Access;
  nav: Nav;
}) {
  const loaded = useLoad(`check/${dataSourceId}`, () => listItems(place));
  // The page stands without it; the failure is said, not hidden.
  if (loaded.error) return <ErrorText error={loaded.error} />;
  const entries = loaded.data ?? [];
  const source = movedSourcesOf(entries).find((each) => each.id === dataSourceId);
  // Kept once all are checked, so that what was done stays said.
  return (
    <Waiting
      place={place}
      source={source ?? { id: dataSourceId, name: '', repointedAt: null }}
      entries={entries}
      access={access}
      nav={nav}
      onConfirmed={loaded.reload}
    />
  );
}
