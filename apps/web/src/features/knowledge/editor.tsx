// Writing a new item and changing one.
import type { KnowledgeSave } from '@datapilot/contracts';
import { LoadFailure, Loading, NoPermission, Notice, Page } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { type ApiError, call } from '@/lib/api';
import { useLoad } from '@/lib/use-load';
import { type Access, currentVersion, getItem, itemApi, knowledgeApi, type Place } from './api';
import { Conflict } from './conflict';
import { contentOf, type Draft, draftOf, emptyDraft, isSource } from './draft';
import { FeedbackContext } from './feedback';
import { type Action, KnowledgeForm } from './form';
import type { Nav } from './nav';
import { backLink } from './parts';

function useActions(access: Access) {
  const t = useI18n().t.knowledge;
  const actions: Action[] = [
    { label: t.submit, save: 'submit' },
    { label: t.saveDraft, save: 'draft' },
  ];
  return access.approve
    ? [{ label: t.saveApprove, save: 'approve' } as Action, ...actions]
    : actions;
}

const helpFor = (t: ReturnType<typeof useI18n>['t']['knowledge'], access: Access, place: Place) =>
  !access.approve
    ? t.saveHelpWriter
    : place.workspaceId
      ? t.saveHelpApprover
      : t.saveHelpOrganization;

/** A refusal that names what stood in the way. */
export function useRefusal(nav: Nav) {
  const { t } = useI18n();
  return (place: Place) =>
    (error: ApiError, draft: Draft, save: KnowledgeSave, close: () => void) => {
      const itemId = error.details?.itemId;
      if (error.code === 'KNOWLEDGE_CONFLICT') {
        return (
          <Conflict
            place={place}
            itemId={itemId}
            draft={draft}
            save={save}
            nav={nav}
            onRename={close}
          />
        );
      }
      if (error.code === 'KNOWLEDGE_PENDING' && itemId) {
        return (
          <div role="alert" className="grid justify-items-start gap-2">
            <p className="text-destructive">{t.errors.KNOWLEDGE_PENDING}</p>
            {nav.link({ screen: 'item', place, itemId }, t.knowledge.pendingOpen)}
          </div>
        );
      }
      return undefined;
    };
}

export function KnowledgeNew({
  place,
  access,
  nav,
  feedbackId,
}: {
  place: Place;
  access: Access;
  nav: Nav;
  /** The feedback on an answer that asked for this definition. */
  feedbackId?: string;
}) {
  const t = useI18n().t.knowledge;
  const actions = useActions(access);
  const refusal = useRefusal(nav);
  if (!access.write) return <NoPermission />;

  const placeFor = (draft: Draft): Place =>
    draft.where === 'organization' ? { organizationId: place.organizationId } : place;

  return (
    <Page title={t.newTitle} back={backLink(nav, { screen: 'list', place }, t.back)}>
      {feedbackId && access.approve && place.workspaceId ? (
        <FeedbackContext place={place} feedbackId={feedbackId} />
      ) : null}
      <KnowledgeForm
        choose
        place={place}
        access={access}
        initial={emptyDraft(place.workspaceId ? 'workspace' : 'organization')}
        actions={actions}
        help={helpFor(t, access, place)}
        onCancel={() => nav.go({ screen: 'list', place })}
        send={async (draft, save) => {
          const target = placeFor(draft);
          const made = await call(
            knowledgeApi(target).post({
              ...contentOf(draft),
              type: draft.type,
              ...(isSource(draft.where) && { dataSourceId: draft.where }),
              save,
            }),
          );
          nav.go({ screen: 'item', place: target, itemId: made.id });
        }}
        refusal={(error, draft, save, close) => refusal(placeFor(draft))(error, draft, save, close)}
      />
    </Page>
  );
}

export function KnowledgeEdit({
  place,
  itemId,
  versionId,
  access,
  nav,
  feedbackId,
  within,
}: {
  place: Place;
  itemId: string;
  /** The feedback on an answer that says what is wrong with it. */
  feedbackId?: string;
  /** For an item of the organization, the workspace that feedback was given in. */
  within?: string;
  /** Starts from this version's text instead of the current one. */
  versionId?: string;
  access: Access;
  nav: Nav;
}) {
  const t = useI18n().t.knowledge;
  const actions = useActions(access);
  const refusal = useRefusal(nav);
  const loaded = useLoad(`edit/${itemId}`, () => getItem(place, itemId));
  if (!access.write) return <NoPermission />;
  if (loaded.error) {
    return <LoadFailure error={loaded.error} onRetry={() => void loaded.reload()} />;
  }
  const item = loaded.data;
  const open = item?.versions.find(
    (version) =>
      version.origin === 'person' && (version.status === 'draft' || version.status === 'pending'),
  );
  const base =
    item?.versions.find((version) => version.id === versionId) ??
    open ??
    (item && currentVersion(item));
  if (!item || !base) return <Loading />;

  const waiting = item.versions.find((version) => version.status === 'pending');
  const workspaceId = place.workspaceId ?? within;
  const toItem = { screen: 'item', place, itemId } as const;

  return (
    <Page title={fill(t.editTitle, { title: base.title })} back={backLink(nav, toItem, base.title)}>
      {waiting ? (
        <Notice>
          <p>
            {waiting.origin === 'ai'
              ? t.pendingAiNotice
              : fill(t.pendingNotice, { name: waiting.authorName ?? t.someone })}
          </p>
          <div>{nav.link({ screen: 'review', place, itemId }, t.pendingOpen)}</div>
        </Notice>
      ) : null}
      {feedbackId && access.approve && workspaceId ? (
        <FeedbackContext
          place={{ organizationId: place.organizationId, workspaceId }}
          feedbackId={feedbackId}
        />
      ) : null}
      <KnowledgeForm
        place={place}
        access={access}
        initial={draftOf(
          item.type,
          item.dataSourceId ?? (item.workspaceId ? 'workspace' : 'organization'),
          base,
        )}
        actions={actions}
        help={helpFor(t, access, place)}
        onCancel={() => nav.go(toItem)}
        send={async (draft, save) => {
          await call(itemApi(place, itemId).versions.post({ ...contentOf(draft), save }));
          nav.go({ screen: 'item', place, itemId });
        }}
        refusal={refusal(place)}
      />
    </Page>
  );
}
