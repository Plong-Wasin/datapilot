import { knowledgeType } from '@datapilot/contracts';
import { type ReactNode, useState } from 'react';
import { Field, Select } from '@/components/ui/field';
import { Empty, LoadFailure, Loading, Page, Rows } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { useLoad } from '@/lib/use-load';
import { type Access, type Entry, listItems, type Place } from './api';
import { Disagreements } from './disagreements';
import type { Nav } from './nav';
import { Flag, useNotUsed, useTrust, useWhere } from './parts';
import { movedSourcesOf, Waiting } from './waiting';

export function stateOf(entry: Entry) {
  if (entry.state === 'deprecated') return 'deprecated';
  if (entry.approvedVersionId) return 'approved';
  if (entry.sentBack) return 'sentBack';
  return entry.openVersion?.status === 'pending'
    ? 'pending'
    : entry.openVersion
      ? 'draft'
      : 'rejected';
}

/** Approved, and waiting for a person to say it still holds. */
const toCheck = (entry: Entry) => entry.state === 'active' && !!entry.notUsed;

const hasState = (entry: Entry, state: string) =>
  (state === 'check' && toCheck(entry)) ||
  stateOf(entry) === state ||
  (entry.state === 'active' && entry.openVersion?.status === state);

const whereOf = (entry: Entry) =>
  entry.dataSourceId ?? (entry.workspaceId ? 'workspace' : 'organization');

const plain = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** Waiting for review here: what belongs to this place, not what it only inherits. */
export const waitingHere = (entries: Entry[], place: Place) =>
  entries.filter(
    (entry) =>
      entry.openVersion?.status === 'pending' && entry.workspaceId === (place.workspaceId ?? null),
  );

/** An item of the organization is read and changed where the organization's knowledge is. */
export const placeOf = (entry: { workspaceId: string | null }, place: Place): Place =>
  entry.workspaceId ? place : { organizationId: place.organizationId };

export function KnowledgeList({
  place,
  access,
  nav,
  discovery,
  check,
}: {
  place: Place;
  access: Access;
  nav: Nav;
  /** The place of the button that starts a discovery. */
  discovery?: ReactNode;
  /** Opens on what waits for a check after this data source moved. */
  check?: string;
}) {
  const { t } = useI18n();
  const k = t.knowledge;
  const where = useWhere();
  const trust = useTrust();
  const notUsed = useNotUsed();
  const loaded = useLoad(`knowledge/${place.organizationId}/${place.workspaceId}`, () =>
    listItems(place),
  );
  const [filter, setFilter] = useState({
    text: '',
    type: '',
    state: check ? 'check' : '',
    where: '',
  });
  const [focus, setFocus] = useState(check);
  // Kept after all are checked, so that what was done stays said.
  const [checked, setChecked] = useState<{ id: string; name: string }[]>([]);
  const set = (name: keyof typeof filter) => (event: { target: { value: string } }) => {
    // Another choice of state is no longer about that one data source.
    if (name === 'state') setFocus(undefined);
    setFilter({ ...filter, [name]: event.target.value });
  };

  const title = place.workspaceId ? k.title : k.organizationTitle;
  const help = place.workspaceId ? k.help : k.organizationHelp;
  if (loaded.error) {
    return <LoadFailure error={loaded.error} onRetry={() => void loaded.reload()} />;
  }
  const entries = loaded.data;
  const found = entries?.filter(
    (entry) =>
      (!filter.type || entry.type === filter.type) &&
      (!filter.state || hasState(entry, filter.state)) &&
      (!focus || entry.movedSources.some((source) => source.id === focus)) &&
      (!filter.where || whereOf(entry) === filter.where) &&
      [entry.title, entry.openVersion?.title ?? ''].some((name) =>
        plain(name).includes(plain(filter.text)),
      ),
  );
  const places = new Map(
    entries?.map((entry) => [whereOf(entry), where(entry, entry.dataSourceName ?? undefined)]),
  );
  const waiting = entries ? waitingHere(entries, place).length : 0;
  // What members say about answers is read beside the review queue, also when nothing waits.
  const feedback =
    access.approve && place.workspaceId && waiting === 0
      ? nav.link({ screen: 'review', place }, k.feedback.title, 'outline')
      : null;

  return (
    <Page title={title} help={help}>
      {!entries || !found ? (
        <Loading />
      ) : entries.length === 0 ? (
        <Empty
          action={
            access.write ? (
              <div className="flex flex-wrap gap-2">
                {nav.link({ screen: 'new', place }, k.writeFirst, 'primary')}
                {discovery}
                {feedback}
              </div>
            ) : undefined
          }
        >
          {access.write ? k.empty : k.emptyReader}
        </Empty>
      ) : (
        <div className="grid min-w-0 gap-4">
          {place.workspaceId ? (
            <Disagreements
              place={{ ...place, workspaceId: place.workspaceId }}
              access={access}
              nav={nav}
              revision={entries.map((entry) => `${entry.approvedVersionId}${entry.state}`).join()}
              onSettled={loaded.reload}
            />
          ) : null}
          {access.write ? (
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              {nav.link({ screen: 'new', place }, k.writeNew, 'primary')}
              {waiting > 0
                ? nav.link(
                    { screen: 'review', place },
                    fill(k.reviewLink, { count: String(waiting) }),
                    'outline',
                  )
                : feedback}
              {discovery}
            </div>
          ) : null}
          {place.workspaceId
            ? [
                ...new Map(
                  [...checked, ...movedSourcesOf(entries)].map((source) => [source.id, source]),
                ).values(),
              ]
                .filter((source) => !focus || source.id === focus)
                .map((source) => (
                  <Waiting
                    key={source.id}
                    place={{ ...place, workspaceId: place.workspaceId as string }}
                    source={source}
                    entries={entries}
                    access={access}
                    onConfirmed={async () => {
                      setChecked((done) => [...done, source]);
                      await loaded.reload();
                    }}
                  />
                ))
            : null}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Field
              className="col-span-2 md:col-span-1"
              label={k.filterText}
              type="search"
              value={filter.text}
              onChange={set('text')}
            />
            <Select label={k.filterType} value={filter.type} onChange={set('type')}>
              <option value="">{k.all}</option>
              {knowledgeType.options.map((type) => (
                <option key={type} value={type}>
                  {k.types[type]}
                </option>
              ))}
            </Select>
            <Select label={k.filterState} value={filter.state} onChange={set('state')}>
              <option value="">{k.all}</option>
              {(['approved', 'pending', 'draft', 'sentBack', 'rejected', 'deprecated'] as const)
                .filter((state) => access.write || state === 'approved' || state === 'deprecated')
                .map((state) => (
                  <option key={state} value={state}>
                    {k.states[state]}
                  </option>
                ))}
              {filter.state === 'check' || entries.some(toCheck) ? (
                <option value="check">{k.check.filter}</option>
              ) : null}
            </Select>
            <Select label={k.filterWhere} value={filter.where} onChange={set('where')}>
              <option value="">{k.all}</option>
              {[...places].map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
          {found.length === 0 ? (
            <p role="status" className="text-muted-foreground">
              {k.noMatch}
            </p>
          ) : (
            <Rows>
              {found.map((entry) => (
                <li key={entry.id}>
                  {nav.link(
                    {
                      screen: 'item',
                      place: placeOf(entry, place),
                      itemId: entry.id,
                      within: entry.workspaceId ? undefined : place.workspaceId,
                    },
                    <>
                      <span className="font-semibold [overflow-wrap:anywhere]">{entry.title}</span>
                      <span className="line-clamp-1 [overflow-wrap:anywhere]">{entry.summary}</span>
                      <span className="flex flex-wrap gap-x-4 text-sm text-muted-foreground">
                        <span>{k.types[entry.type]}</span>
                        <span>{k.states[stateOf(entry)]}</span>
                        <span className="[overflow-wrap:anywhere]">
                          {where(entry, entry.dataSourceName ?? undefined)}
                        </span>
                      </span>
                      {entry.approvedAt && entry.state === 'active' ? (
                        <span className="text-sm text-muted-foreground">
                          {trust(entry.approvedByName, entry.approvedAt)}
                        </span>
                      ) : null}
                      {entry.approvedVersionId && entry.openVersion ? (
                        <span className="text-sm">
                          {entry.openVersion.status === 'pending' ? k.changeWaiting : k.changeDraft}
                        </span>
                      ) : null}
                      {entry.hidden ? <Flag>{k.hidden}</Flag> : null}
                      {entry.notUsed ? (
                        <Flag>{notUsed(entry.notUsed)}</Flag>
                      ) : entry.needsReview ? (
                        <Flag>{k.needsReview}</Flag>
                      ) : null}
                      {entry.overriddenByItemId ? <Flag>{k.overridden}</Flag> : null}
                    </>,
                    'row',
                  )}
                </li>
              ))}
            </Rows>
          )}
        </div>
      )}
    </Page>
  );
}
