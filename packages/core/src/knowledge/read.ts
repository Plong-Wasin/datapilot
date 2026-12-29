import type { KnowledgeListInput, KnowledgeNotUsed, KnowledgeType } from '@datapilot/contracts';
import { knowledgeListInput } from '@datapilot/contracts';
import { dataSources, knowledgeItems, knowledgeVersions, user } from '@datapilot/db';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { type Actor, can } from '../access/access.ts';
import { notFound, parseId } from '../access/errors.ts';
import { type Db, type Executor, requireOrganization, requireWorkspace } from '../access/load.ts';
import { allowedObjects } from '../data-sources/index.ts';
import { parse, type Reference, referencedSource, referenceKey, tableKey } from './content.ts';

export type KnowledgeItem = typeof knowledgeItems.$inferSelect;
export type KnowledgeVersion = Omit<
  typeof knowledgeVersions.$inferSelect,
  'organizationId' | 'references' | 'confirmedMissing'
> & { references: Reference[]; confirmedMissing: string[] };

type KnowledgePermission = 'knowledge.view' | 'knowledge.write' | 'knowledge.approve';

/** Titles that differ only in case, width, spacing or invisible characters are the same (K11). */
export const normaliseTitle = (title: string) =>
  title
    .normalize('NFKC')
    .replace(/\u200B|\u200C|\u200D|\u2060|\uFEFF/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** The actor may do this to knowledge of the workspace, or of the organization without one. */
export async function requireScope(
  db: Executor,
  actor: Actor,
  workspaceId: string | undefined,
  permission: KnowledgePermission,
): Promise<void> {
  if (workspaceId === undefined) requireOrganization(actor, permission);
  else await requireWorkspace(db, actor, workspaceId, permission);
}

/** An item of exactly this workspace, or of the organization without one. */
export async function findItem(
  db: Executor,
  actor: Actor,
  workspaceId: string | undefined,
  itemId: string,
): Promise<KnowledgeItem> {
  const [item] = await db
    .select()
    .from(knowledgeItems)
    .where(
      and(
        eq(knowledgeItems.id, parseId(itemId)),
        eq(knowledgeItems.organizationId, actor.organizationId),
        workspaceId === undefined
          ? isNull(knowledgeItems.workspaceId)
          : eq(knowledgeItems.workspaceId, parseId(workspaceId)),
      ),
    );
  if (!item) throw notFound();
  return item;
}

/** Newest first, by item. */
export async function versionsOf(db: Executor, itemIds: string[]) {
  const found = new Map<string, KnowledgeVersion[]>(itemIds.map((id) => [id, []]));
  if (itemIds.length === 0) return found;
  const rows = await db
    .select()
    .from(knowledgeVersions)
    .where(inArray(knowledgeVersions.itemId, itemIds))
    .orderBy(desc(knowledgeVersions.number));
  for (const { organizationId, references, confirmedMissing, ...row } of rows) {
    found.get(row.itemId)?.push({
      ...row,
      references: references as Reference[],
      confirmedMissing: confirmedMissing as string[],
    });
  }
  return found;
}

/** Of one data source now: whether it exists, and the allowed tables with their columns. */
type Source = {
  name: string;
  gone: boolean;
  /** When it was last pointed to another database. */
  repointedAt: Date | null;
  tables: Map<string, Set<string>>;
};

async function sourcesOf(db: Executor, ids: string[]): Promise<Map<string, Source>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({
      id: dataSources.id,
      name: dataSources.name,
      deletedAt: dataSources.deletedAt,
      repointedAt: dataSources.repointedAt,
    })
    .from(dataSources)
    .where(inArray(dataSources.id, wanted));
  const found = new Map<string, Source>();
  for (const row of rows) {
    const objects = await allowedObjects(db, row.id);
    found.set(row.id, {
      name: row.name,
      gone: row.deletedAt !== null,
      repointedAt: row.repointedAt,
      tables: new Map(
        objects.map((object) => [
          tableKey(object),
          new Set(object.columns.map((column) => column.name)),
        ]),
      ),
    });
  }
  return found;
}

/**
 * `approver` sees everything, marked. `writer` does not see what speaks about a closed table or a
 * gone data source. `reader` sees, besides, only what was approved.
 */
type Rank = 'approver' | 'writer' | 'reader';

function rankOf(actor: Actor, workspaceId: string | null): Rank {
  const resource = {
    organizationId: actor.organizationId,
    workspaceId: workspaceId ?? undefined,
  };
  if (can(actor, 'knowledge.approve', resource)) return 'approver';
  return can(actor, 'knowledge.write', resource) ? 'writer' : 'reader';
}

const wasApproved = (version: KnowledgeVersion) =>
  version.status === 'approved' || (version.status === 'superseded' && version.reviewedAt !== null);

/** What the actor gets of an item: `undefined` when it is not there for them (K9, K12). */
function present(
  actor: Actor,
  item: KnowledgeItem,
  versions: KnowledgeVersion[],
  sources: Map<string, Source>,
) {
  const rank = rankOf(actor, item.workspaceId);
  const blocked = (version: KnowledgeVersion) =>
    (item.dataSourceId !== null && sources.get(item.dataSourceId)?.gone !== false) ||
    version.references.some((reference) => {
      const source = sources.get(reference.dataSourceId);
      return (
        !source ||
        source.gone ||
        !source.tables.has(tableKey({ schema: reference.schema, name: reference.table }))
      );
    });
  const approved = versions.find((version) => version.id === item.approvedVersionId);
  // The version that stands for the item: the one in use, else the newest.
  const current = approved ?? versions[0];
  if (!current) return undefined;
  if (rank === 'reader' && !approved) return undefined;
  if (rank !== 'approver' && blocked(current)) return undefined;

  /** The data sources a version speaks about that moved after a person last vouched for it. */
  const movedSources = (version: KnowledgeVersion) => {
    const vouched = version.confirmedAt ?? version.reviewedAt;
    if (!vouched) return [];
    const about = new Set([
      ...(item.dataSourceId ? [item.dataSourceId] : []),
      ...version.references.map((reference) => reference.dataSourceId),
    ]);
    return [...about].filter((id) => (sources.get(id)?.repointedAt ?? 0) > vouched);
  };
  /** The columns it names that are gone, and that nobody said it holds without. */
  const missing = current.references.filter((reference) => {
    const columns = sources
      .get(reference.dataSourceId)
      ?.tables.get(tableKey({ schema: reference.schema, name: reference.table }));
    return (
      columns !== undefined &&
      !!reference.column &&
      !columns.has(reference.column) &&
      !current.confirmedMissing.includes(referenceKey(reference))
    );
  });
  const moved = approved ? movedSources(approved) : [];
  const [gone] = missing;
  const notUsed: KnowledgeNotUsed | null = !approved
    ? null
    : moved.length > 0
      ? { reason: 'database_changed' }
      : gone
        ? { reason: 'column_removed', column: `${gone.schema}.${gone.table}.${gone.column}` }
        : null;
  const shown = versions.filter(
    (version) =>
      rank === 'approver' || (!blocked(version) && (rank === 'writer' || wasApproved(version))),
  );
  return {
    hidden: blocked(current),
    needsReview: missing.length > 0,
    notUsed,
    moved,
    missing: missing.map(referenceKey),
    missingColumns: missing.map(({ schema, table, column }) => `${schema}.${table}.${column}`),
    current,
    versions: shown.map((version) => ({
      ...version,
      hidden: blocked(version),
      moved: movedSources(version).length > 0,
    })),
  };
}

async function presentAll(db: Executor, actor: Actor, items: KnowledgeItem[]) {
  const versions = await versionsOf(
    db,
    items.map((item) => item.id),
  );
  const sources = await sourcesOf(db, [
    ...items.flatMap((item) => item.dataSourceId ?? []),
    ...[...versions.values()]
      .flat()
      .flatMap((version) => version.references.map((reference) => reference.dataSourceId)),
  ]);
  return items.flatMap((item) => {
    const view = present(actor, item, versions.get(item.id) ?? [], sources);
    return view ? [{ item, sources, ...view }] : [];
  });
}

/** The names of these people, by id. */
async function namesOf(db: Executor, ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({ id: user.id, name: user.name })
    .from(user)
    .where(inArray(user.id, wanted));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** The item as the actor may see it, else 404. */
export async function viewItem(db: Executor, actor: Actor, item: KnowledgeItem) {
  const [view] = await presentAll(db, actor, [item]);
  if (!view) throw notFound();
  return view;
}

export async function getKnowledge(
  db: Db,
  actor: Actor,
  workspaceId: string | undefined,
  itemId: string,
) {
  await requireScope(db, actor, workspaceId, 'knowledge.view');
  const view = await viewItem(db, actor, await findItem(db, actor, workspaceId, itemId));
  const { organizationId, ...item } = view.item;
  const names = await namesOf(
    db,
    view.versions.flatMap((version) => [version.authorUserId, version.reviewerUserId]),
  );
  // Only the data sources that what is shown speaks about.
  const spoken = [
    item.dataSourceId,
    ...view.versions.flatMap((version) => version.references.map((each) => each.dataSourceId)),
  ];
  return {
    ...item,
    hidden: view.hidden,
    needsReview: view.needsReview,
    notUsed: view.notUsed,
    missingColumns: view.missingColumns,
    sourceNames: Object.fromEntries(
      spoken.flatMap((id) => {
        const source = id ? view.sources.get(id) : undefined;
        return source ? [[id as string, source.name]] : [];
      }),
    ),
    /** What a confirmation names, so that it is refused if a data source moved since. */
    repointedAt: Object.fromEntries(
      spoken.flatMap((id) => {
        const source = id ? view.sources.get(id) : undefined;
        return source ? [[id as string, source.repointedAt?.toISOString() ?? null]] : [];
      }),
    ),
    versions: view.versions.map(({ confirmedMissing, moved, ...version }) => ({
      ...version,
      mine: version.authorUserId === actor.userId,
      authorName: names.get(version.authorUserId ?? '') ?? null,
      reviewerName: names.get(version.reviewerUserId ?? '') ?? null,
    })),
  };
}

/** How narrow a scope is. */
const width = (item: KnowledgeItem) => (item.dataSourceId ? 2 : item.workspaceId ? 1 : 0);

const sameName = (type: KnowledgeType, title: string) =>
  JSON.stringify([type, normaliseTitle(title)]);

/** Every item of the organization, and with a workspace of the workspace, as the actor sees it. */
export async function readKnowledge(
  db: Executor,
  actor: Actor,
  workspaceId: string | undefined,
  { type, dataSourceId }: { type?: KnowledgeType; dataSourceId?: string } = {},
) {
  await requireScope(db, actor, workspaceId, 'knowledge.view');
  if (dataSourceId !== undefined) {
    await referencedSource(
      { db: db as Db },
      actor,
      { workspaceId: workspaceId ?? null },
      dataSourceId,
    );
  }
  const items = await db
    .select()
    .from(knowledgeItems)
    .where(
      and(
        eq(knowledgeItems.organizationId, actor.organizationId),
        workspaceId === undefined
          ? isNull(knowledgeItems.workspaceId)
          : or(
              isNull(knowledgeItems.workspaceId),
              eq(knowledgeItems.workspaceId, parseId(workspaceId)),
            ),
        dataSourceId === undefined
          ? undefined
          : or(isNull(knowledgeItems.dataSourceId), eq(knowledgeItems.dataSourceId, dataSourceId)),
        type ? eq(knowledgeItems.type, type) : undefined,
      ),
    );
  return presentAll(db, actor, items);
}

export type KnowledgeView = Awaited<ReturnType<typeof readKnowledge>>[number];

/**
 * The list entries of what was read, for the whole workspace or one of its data sources. An item
 * with the same type and title in a narrower scope overrides a wider one; a data source's items
 * override only when the list is narrowed to it, and are else named on the wider item.
 */
export function entriesOf(all: KnowledgeView[], dataSourceId?: string) {
  const views = dataSourceId
    ? all.filter(({ item }) => !item.dataSourceId || item.dataSourceId === dataSourceId)
    : all;
  // Only what is in use overrides.
  const inUse = new Map<string, KnowledgeView[]>();
  for (const view of views) {
    const { item, current, hidden, notUsed } = view;
    if (!item.approvedVersionId || item.state !== 'active' || hidden || notUsed) continue;
    const name = sameName(item.type, current.title);
    const others = inUse.get(name);
    if (others) others.push(view);
    else inUse.set(name, [view]);
  }
  for (const others of inUse.values()) others.sort((a, b) => width(b.item) - width(a.item));

  // What would override, but waits for a person to check it after its data source moved.
  const unchecked = views.filter(
    ({ item, hidden, notUsed }) =>
      item.approvedVersionId &&
      item.state === 'active' &&
      !hidden &&
      notUsed?.reason === 'database_changed',
  );

  return views.map((view) => {
    const { item, sources, current, versions, hidden, needsReview, notUsed } = view;
    const open = versions.filter(
      (version) => version.status === 'draft' || version.status === 'pending',
    );
    const waiting = open.find((version) => version.status === 'pending') ?? open[0];
    const approved = item.approvedVersionId ? current : undefined;
    const narrower = approved
      ? (inUse.get(sameName(item.type, approved.title)) ?? []).filter(
          (other) => width(other.item) > width(item),
        )
      : [];
    const instead = narrower.find((other) => dataSourceId || !other.item.dataSourceId);
    const narrowerWaits = approved
      ? unchecked.flatMap((other) =>
          width(other.item) > width(item) &&
          sameName(other.item.type, other.current.title) === sameName(item.type, approved.title)
            ? [{ dataSourceId: other.item.dataSourceId ?? (other.moved[0] as string) }]
            : [],
        )
      : [];
    return {
      id: item.id,
      type: item.type,
      state: item.state,
      workspaceId: item.workspaceId,
      dataSourceId: item.dataSourceId,
      approvedVersionId: item.approvedVersionId,
      title: current.title,
      approvedByUserId: approved?.reviewerUserId ?? null,
      approvedAt: approved?.reviewedAt ?? null,
      dataSourceName: item.dataSourceId ? (sources.get(item.dataSourceId)?.name ?? null) : null,
      openVersion: waiting
        ? { id: waiting.id, status: waiting.status, origin: waiting.origin, title: waiting.title }
        : null,
      hidden,
      needsReview,
      notUsed,
      /** The data sources that moved after a person last vouched for the version in use. */
      movedSources: view.moved.map((id) => ({
        id,
        name: sources.get(id)?.name ?? '',
        repointedAt: sources.get(id)?.repointedAt?.toISOString() ?? null,
      })),
      overriddenByItemId: instead?.item.id ?? null,
      narrowerWaits,
      overriddenFor: dataSourceId
        ? []
        : narrower.flatMap((other) =>
            other.item.dataSourceId
              ? [{ dataSourceId: other.item.dataSourceId, itemId: other.item.id }]
              : [],
          ),
    };
  });
}

export async function listKnowledge(
  db: Db,
  actor: Actor,
  workspaceId: string | undefined,
  query: KnowledgeListInput = {},
) {
  const { type, q, dataSourceId } = parse(knowledgeListInput, query);
  const views = await readKnowledge(db, actor, workspaceId, { type, dataSourceId });
  const names = await namesOf(
    db,
    views.flatMap((view) => [
      view.current.reviewerUserId,
      ...view.versions.map((version) => version.authorUserId),
    ]),
  );
  const part = normaliseTitle(q ?? '');
  const viewOf = new Map(views.map((view) => [view.item.id, view]));
  return entriesOf(views, dataSourceId)
    .map((entry) => {
      const view = viewOf.get(entry.id) as KnowledgeView;
      const open = view.versions.find((version) => version.id === entry.openVersion?.id);
      return {
        ...entry,
        approvedByName: names.get(entry.approvedByUserId ?? '') ?? null,
        openVersion: entry.openVersion && {
          ...entry.openVersion,
          discoveryId: open?.discoveryId ?? null,
          authorName: names.get(open?.authorUserId ?? '') ?? null,
        },
        /** The first line of what it means, for a list. */
        summary: view.current.body.trim().split('\n')[0]?.slice(0, 200) ?? '',
        /** Turned down with a note, so that it can be started again. */
        sentBack: view.current.status === 'rejected' && view.current.reviewNote !== null,
      };
    })
    .filter(
      (entry) =>
        !part ||
        [entry.title, entry.openVersion?.title].some(
          (title) => title !== undefined && normaliseTitle(title).includes(part),
        ),
    )
    .sort((a, b) => a.type.localeCompare(b.type) || a.title.localeCompare(b.title, 'th'));
}

/**
 * What an answer may rest on (K5, K8): approved, not deprecated, not hidden from anyone, not
 * waiting for a person to say it still holds, and not overridden by a narrower scope.
 */
export function retrievableOf<Entry extends ReturnType<typeof entriesOf>[number]>(
  entries: Entry[],
) {
  return entries.flatMap((entry) =>
    entry.approvedVersionId &&
    entry.state === 'active' &&
    !entry.hidden &&
    !entry.notUsed &&
    !entry.overriddenByItemId
      ? [{ ...entry, versionId: entry.approvedVersionId }]
      : [],
  );
}

export async function retrievableKnowledge(
  db: Db,
  actor: Actor,
  workspaceId: string,
  dataSourceId?: string,
) {
  const found = await listKnowledge(db, actor, workspaceId, { dataSourceId });
  // Names of people, and what only the screens show, never go to a model.
  return retrievableOf(found).map(
    ({ approvedByName, summary, sentBack, openVersion, ...entry }) => ({
      ...entry,
      openVersion: openVersion && {
        id: openVersion.id,
        status: openVersion.status,
        origin: openVersion.origin,
        title: openVersion.title,
      },
    }),
  );
}

/**
 * Those of these versions that are not hidden from the actor now (K9): of the organization or of
 * this workspace, readable by them, and about no closed table or gone data source. `current` is
 * false once another version is in use, the item was deprecated or it is not used. `moved` says
 * that its database moved after a person last vouched for it.
 */
export async function openVersions(
  db: Executor,
  actor: Actor,
  workspaceId: string,
  versionIds: string[],
) {
  type Open = {
    itemId: string;
    title: string;
    approvedAt: Date | null;
    current: boolean;
    moved: boolean;
    /** Why the item is not used, on the version in use only. */
    notUsed: KnowledgeNotUsed | null;
    /** `null` for an item of the organization. */
    workspaceId: string | null;
    deprecated: boolean;
  };
  const open = new Map<string, Open>();
  if (versionIds.length === 0) return open;
  const rows = await db
    .select({ item: knowledgeItems })
    .from(knowledgeVersions)
    .innerJoin(knowledgeItems, eq(knowledgeItems.id, knowledgeVersions.itemId))
    .where(
      and(
        inArray(knowledgeVersions.id, versionIds),
        eq(knowledgeItems.organizationId, actor.organizationId),
        or(isNull(knowledgeItems.workspaceId), eq(knowledgeItems.workspaceId, workspaceId)),
      ),
    );
  const items = [...new Map(rows.map(({ item }) => [item.id, item])).values()];
  for (const { item, versions, hidden, notUsed } of await presentAll(db, actor, items)) {
    if (hidden) continue;
    for (const version of versions) {
      if (version.hidden || !versionIds.includes(version.id)) continue;
      open.set(version.id, {
        itemId: item.id,
        title: version.title,
        approvedAt: wasApproved(version) ? version.reviewedAt : null,
        current: item.state === 'active' && item.approvedVersionId === version.id && !notUsed,
        moved: version.moved,
        notUsed: item.approvedVersionId === version.id ? notUsed : null,
        workspaceId: item.workspaceId,
        deprecated: item.state === 'deprecated',
      });
    }
  }
  return open;
}

/** One version as an answer cites it: what it is called and since when it was approved. */
export async function getKnowledgeVersion(
  db: Db,
  actor: Actor,
  workspaceId: string,
  versionId: string,
) {
  await requireScope(db, actor, workspaceId, 'knowledge.view');
  const id = parseId(versionId);
  const found = (await openVersions(db, actor, workspaceId, [id])).get(id);
  if (!found) throw notFound();
  const { moved, workspaceId: at, deprecated, ...version } = found;
  return version;
}
