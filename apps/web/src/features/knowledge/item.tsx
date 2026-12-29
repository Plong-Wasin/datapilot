// One item: what it says, where it applies, who approved it, and what can be done with it.

import { Button } from '@/components/ui/button';
import { Confirm } from '@/components/ui/confirm';
import { ErrorText, LoadFailure, Loading, Notice, Page } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import {
  type Access,
  currentVersion,
  getItem,
  itemApi,
  type Place,
  readOf,
  type Version,
} from './api';
import { ContentView } from './content-view';
import { Disagreements } from './disagreements';
import { History } from './history';
import type { Nav } from './nav';
import { backLink, Flag, useNotUsed, useTrust, useWhere } from './parts';
import { refusalText } from './refusal';

export function KnowledgeItem({
  place,
  itemId,
  access,
  nav,
  within,
}: {
  place: Place;
  itemId: string;
  access: Access;
  nav: Nav;
  /** For an item of the organization, the workspace whose conflicts and overrides to tell. */
  within?: string;
}) {
  const { t } = useI18n();
  const k = t.knowledge;
  const where = useWhere();
  const trust = useTrust();
  const notUsed = useNotUsed();
  const { busy, error, run } = useAction();
  const loaded = useLoad(`item/${itemId}`, () => getItem(place, itemId));
  if (loaded.error) {
    return <LoadFailure error={loaded.error} onRetry={() => void loaded.reload()} />;
  }
  const item = loaded.data;
  const current = item && currentVersion(item);
  if (!item || !current) return <Loading />;

  const api = itemApi(place, itemId);
  const workspaceId = place.workspaceId ?? within;
  const act = (action: () => Promise<unknown>) =>
    run(async () => {
      try {
        await action();
      } finally {
        await loaded.reload();
      }
    });
  const approved = item.versions.find((version) => version.id === item.approvedVersionId);
  const active = item.state === 'active';
  const waiting = item.versions.some((version) => version.status === 'pending');
  const source = item.dataSourceId ? item.sourceNames[item.dataSourceId] : undefined;
  const restore = (version: Version) =>
    act(() =>
      call(
        api.versions({ versionId: version.id }).restore.post({
          save: access.approve ? 'approve' : 'submit',
          read: readOf(item),
        }),
      ),
    );

  return (
    <Page title={current.title} back={backLink(nav, { screen: 'list', place }, k.back)}>
      <div className="grid min-w-0 gap-4">
        {waiting && active ? (
          <Notice>
            <p>{k.changeWaiting}</p>
            {access.write ? (
              <div>{nav.link({ screen: 'review', place, itemId }, k.review.title, 'outline')}</div>
            ) : null}
          </Notice>
        ) : null}
        <p className="flex flex-wrap gap-x-4 text-muted-foreground">
          <span>{k.types[item.type]}</span>
          <span className="[overflow-wrap:anywhere]">{where(item, source)}</span>
        </p>
        <p className="font-medium">
          {!active
            ? k.deprecatedNote
            : approved
              ? trust(approved.reviewerName, approved.reviewedAt)
              : k.notApproved}
        </p>
        {item.hidden ? <Flag>{k.hidden}</Flag> : null}
        {item.notUsed && active ? (
          <div className="grid min-w-0 justify-items-start gap-2">
            <Flag>
              {notUsed(
                item.notUsed.reason === 'column_removed'
                  ? { ...item.notUsed, column: item.missingColumns.join(', ') }
                  : item.notUsed,
              )}
            </Flag>
            {!access.approve ? (
              <p className="text-sm text-muted-foreground">{k.review.waits}</p>
            ) : (
              <Confirm
                trigger="outline"
                calm
                label={k.check.stillRight}
                consequence={fill(k.check.consequence, { name: current.title })}
                confirmLabel={k.check.confirm}
                disabled={busy}
                onConfirm={() =>
                  act(() =>
                    call(
                      api.confirm.post({
                        versionId: item.approvedVersionId as string,
                        repointedAt: item.repointedAt,
                      }),
                    ),
                  )
                }
              />
            )}
          </div>
        ) : null}
        {item.needsReview && item.notUsed?.reason !== 'column_removed' ? (
          <Flag>{fill(k.missingColumns, { names: item.missingColumns.join(', ') })}</Flag>
        ) : null}
        {workspaceId ? (
          <Disagreements
            place={{ organizationId: place.organizationId, workspaceId }}
            access={access}
            nav={nav}
            itemId={itemId}
            revision={`${item.approvedVersionId}${item.state}`}
          />
        ) : null}
        <ContentView version={current} />
        <ErrorText error={error} />
        {refusalText(t, error) ? (
          <p className="text-sm [overflow-wrap:anywhere]">{refusalText(t, error)}</p>
        ) : null}
        <div className="flex flex-wrap items-start gap-2">
          {access.write && active
            ? nav.link({ screen: 'edit', place, itemId }, k.edit, 'primary')
            : null}
          {access.approve && active && approved ? (
            <Confirm
              label={k.deprecate}
              consequence={fill(k.deprecateConsequence, {
                name: current.title,
                where: where(item, source),
              })}
              confirmLabel={k.deprecateConfirm}
              disabled={busy}
              onConfirm={() => act(() => call(api.deprecate.post()))}
            />
          ) : null}
          {access.approve && !active ? (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void act(() => call(api.reactivate.post()))}
            >
              {k.reactivate}
            </Button>
          ) : null}
          {access.approve && !item.approvedVersionId ? (
            <Confirm
              label={k.remove}
              consequence={k.removeConsequence}
              confirmLabel={k.removeConfirm}
              disabled={busy}
              onConfirm={() =>
                run(async () => {
                  await call(api.delete());
                  nav.go({ screen: 'list', place });
                })
              }
            />
          ) : null}
        </div>
      </div>
      <History
        place={place}
        item={item}
        access={access}
        nav={nav}
        busy={busy}
        onRestore={restore}
        onSubmit={(version) =>
          void act(() => call(api.versions({ versionId: version.id }).submit.post()))
        }
      />
    </Page>
  );
}
