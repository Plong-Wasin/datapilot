// Searching a data source's schema for knowledge: what it will do, how far it is, what it found.
import { Info } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/field';
import {
  Empty,
  ErrorText,
  LoadFailure,
  Loading,
  NoPermission,
  Notice,
  Page,
  Section,
} from '@/components/ui/states';
import { listSources, type Place as SourcePlace, sourceApi } from '@/features/data-sources/api';
import { usePoll } from '@/features/data-sources/use-poll';
import { fill, useI18n } from '@/i18n';
import { ApiError, call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import type { Access, Place } from './api';
import type { Nav } from './nav';
import { backLink } from './parts';

export function Discovery({ place, access, nav }: { place: Place; access: Access; nav: Nav }) {
  const k = useI18n().t.knowledge;
  const d = k.discovery;
  const [chosen, setChosen] = useState('');
  const { workspaceId = '' } = place;
  const at: SourcePlace = { organizationId: place.organizationId, workspaceId };
  const sources = useLoad(`discovery-sources/${workspaceId}`, () =>
    access.write ? listSources(at) : Promise.resolve([]),
  );
  if (!access.write) return <NoPermission />;
  if (sources.error) {
    return <LoadFailure error={sources.error} onRetry={() => void sources.reload()} />;
  }
  const source = sources.data?.find((each) => each.id === chosen) ?? sources.data?.[0];
  return (
    <Page title={d.title} help={d.help} back={backLink(nav, { screen: 'list', place }, k.back)}>
      <div className="grid min-w-0 gap-6">
        {!sources.data ? (
          <Loading />
        ) : !source ? (
          <Empty>{d.noSource}</Empty>
        ) : (
          <>
            {sources.data.length > 1 ? (
              <Select
                label={k.source}
                value={source.id}
                onChange={(event) => setChosen(event.target.value)}
              >
                {sources.data.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </Select>
            ) : null}
            <OfSource
              key={source.id}
              at={at}
              place={place}
              access={access}
              nav={nav}
              source={source}
            />
          </>
        )}
      </div>
    </Page>
  );
}

const LIMITS = ['tables', 'tokens', 'time'] as const;

function OfSource({
  at,
  place,
  access,
  nav,
  source,
}: {
  at: SourcePlace;
  place: Place;
  access: Access;
  nav: Nav;
  source: { id: string; name: string };
}) {
  const { language, t } = useI18n();
  const d = t.knowledge.discovery;
  const api = sourceApi(at, source.id).discoveries;
  const { busy, error, run } = useAction();
  const loaded = useLoad(`discovery/${source.id}`, async () => {
    const [found, estimate] = await Promise.all([
      call(api.get()),
      call(api.estimate.get()).catch((failure: unknown) => {
        if (failure instanceof ApiError && failure.code === 'NO_ALLOWED_TABLES') return null;
        throw failure;
      }),
    ]);
    return { latest: found[0], estimate };
  });
  const latest = loaded.data?.latest;
  const open = latest?.status === 'queued' || latest?.status === 'running';
  usePoll(open, loaded.reload);
  if (loaded.error) {
    return <LoadFailure error={loaded.error} onRetry={() => void loaded.reload()} />;
  }
  if (!loaded.data) return <Loading />;
  const { estimate } = loaded.data;
  const progress = latest?.progress;
  const count = (value: number | undefined) => String(value ?? 0);
  const act = (action: () => Promise<unknown>) =>
    run(async () => {
      try {
        await action();
      } finally {
        // Somebody else may have started one: show theirs beside the refusal.
        await loaded.reload();
      }
    });
  const review =
    (progress?.proposed ?? 0) > 0 ? (
      <div>{nav.link({ screen: 'review', place }, d.review, 'primary')}</div>
    ) : null;

  return (
    <div className="grid min-w-0 gap-6">
      {latest && open ? (
        <Section title={latest.status === 'queued' ? d.queued : d.running}>
          {latest.mine ? null : (
            <p>{fill(d.startedBy, { name: latest.requestedByName ?? t.knowledge.someone })}</p>
          )}
          {latest.status === 'running' ? (
            <p role="status">
              {fill(d.progress, {
                tables: count(progress?.tables),
                proposed: count(progress?.proposed),
              })}
            </p>
          ) : null}
          <div>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void act(() => call(api({ discoveryId: latest.id }).cancel.post()))}
            >
              {d.cancel}
            </Button>
          </div>
        </Section>
      ) : null}
      {latest && !open ? (
        <Section title={d.last}>
          <div role="status" className="grid gap-2">
            {latest.status === 'failed' ? (
              <>
                <p className="font-medium text-destructive">{d.failed}</p>
                <p>
                  {(d.reasons as Record<string, string>)[latest.errorCode ?? ''] ?? d.reasons.model}
                </p>
              </>
            ) : null}
            {latest.status === 'cancelled' ? <p>{d.cancelled}</p> : null}
            {LIMITS.filter((limit) => limit === progress?.stoppedBy).map((limit) => (
              <p key={limit} className="text-notice-foreground">
                {d.limits[limit]}
              </p>
            ))}
            {(progress?.proposed ?? 0) > 0 ? (
              <p>{fill(d.proposed, { count: count(progress?.proposed) })}</p>
            ) : latest.status === 'succeeded' ? (
              <p>{d.nothingNew}</p>
            ) : null}
            {(progress?.known ?? 0) > 0 ? (
              <p className="text-muted-foreground">
                {fill(d.known, { count: count(progress?.known) })}
              </p>
            ) : null}
          </div>
          {review}
        </Section>
      ) : null}
      {open ? review : null}
      <ErrorText error={error} />
      {open ? null : !estimate ? (
        <Notice>
          <p>{d.nothingAllowed}</p>
          {access.approve ? (
            <div>
              {nav.link({ screen: 'tables', place, itemId: source.id }, d.allowTables, 'outline')}
            </div>
          ) : (
            <p>{d.askAdmin}</p>
          )}
        </Notice>
      ) : (
        <div className="grid justify-items-start gap-3">
          {estimate.modelCalls > 0 ? (
            <>
              <p>
                {fill(d.scope, {
                  name: source.name,
                  tables: String(estimate.tables),
                })}
              </p>
              <p data-note className="flex max-w-prose gap-2 text-sm text-muted-foreground">
                <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span>{d.sent}</span>
              </p>
            </>
          ) : (
            <Notice>
              <p>{fill(d.scope, { name: source.name, tables: String(estimate.tables) })}</p>
              <p>{d.noModel}</p>
              <div>{nav.link({ screen: 'models', place }, d.chooseModel, 'outline')}</div>
            </Notice>
          )}
          <Button disabled={busy} onClick={() => void act(() => call(api.post({ language })))}>
            {d.start}
          </Button>
        </div>
      )}
    </div>
  );
}
