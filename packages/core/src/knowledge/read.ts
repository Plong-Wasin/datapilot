import type { KnowledgeListInput, KnowledgeType } from '@datapilot/contracts';
import { knowledgeListInput } from '@datapilot/contracts';
import { dataSources, knowledgeItems, knowledgeVersions, user } from '@datapilot/db';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { type Actor, can } from '../access/access.ts';
import { notFound, parseId } from '../access/errors.ts';
import { type Db, type Executor, requireOrganization, requireWorkspace } from '../access/load.ts';
import { allowedObjects } from '../data-sources/index.ts';
import { parse, type Reference, referencedSource, tableKey } from './content.ts';

export type KnowledgeItem = typeof knowledgeItems.$inferSelect;
export type KnowledgeVersion = Omit<
  typeof knowledgeVersions.$inferSelect,
  'organizationId' | 'references'
> & { references: Reference[] };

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
  for (const { organizationId, references, ...row } of rows) {
    found.get(row.itemId)?.push({ ...row, references: references as Reference[] });
  }
  return found;
}

/** Of one data source now: whether it exists, and the allowed tables with their columns. */
type Source = { name: string; gone: boolean; tables: Map<string, Set<string>> };

async function sourcesOf(db: Executor, ids: string[]): Promise<Map<string, Source>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({ id: dataSources.id, name: dataSources.name, deletedAt: dataSources.deletedAt })
    .from(dataSources)
    .where(inArray(dataSources.id, wanted));
  const found = new Map<string, Source>();
  for (const row of rows) {
    const objects = await allowedObjects(db, row.id);
    found.set(row.id, {
      name: row.name,
      gone: row.deletedAt !== null,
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

  const missingColumns = current.references.flatMap(({ dataSourceId, schema, table, column }) => {
    const columns = sources.get(dataSourceId)?.tables.get(tableKey({ schema, name: table }));
    return columns !== undefined && column && !columns.has(column)
      ? [`${schema}.${table}.${column}`]
      : [];
  });
  const shown = versions.filter(
    (version) =>
      rank === 'approver' || (!blocked(version) && (rank === 'writer' || wasApproved(version))),
  );
  return {
    hidden: blocked(current),
    needsReview: missingColumns.length > 0,
    missingColumns,
    current,
    versions: shown.map((version) => ({ ...version, hidden: blocked(version) })),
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
    missingColumns: view.missingColumns,
    sourceNames: Object.fromEntries(
      spoken.flatMap((id) => {
        const source = id ? view.sources.get(id) : undefined;
        return source ? [[id as string, source.name]] : [];
      }),
    ),
    versions: view.versions.map((version) => ({
      ...version,
      authorName: names.get(version.authorUserId ?? '') ?? null,
      reviewerName: names.get(version.reviewerUserId ?? '') ?? null,
    })),
  };
}

/** How narrow a scope is. */
const width = (item: KnowledgeItem) => (item.dataSourceId ? 2 : item.workspaceId ? 1 : 0);

const sameName = (type: KnowledgeType, title: string) =>
  JSON.stringify([type, normaliseTitle(title)]);

/**
 * The items of the organization, and with a workspace those of the workspace and its data
 * sources. An item with the same type and title in a narrower scope overrides a wider one; a
 * data source's items override only when the list is narrowed to it.
 */
export async function listKnowledge(
  db: Db,
  actor: Actor,
  workspaceId: string | undefined,
  query: KnowledgeListInput = {},
) {
  const { type, q, dataSourceId } = parse(knowledgeListInput, query);
  await requireScope(db, actor, workspaceId, 'knowledge.view');
  if (dataSourceId !== undefined) {
    await referencedSource({ db }, actor, { workspaceId: workspaceId ?? null }, dataSourceId);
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
  const views = await presentAll(db, actor, items);

  // Only what is in use overrides.
  const inUse = views.filter(
    (view) =>
      view.item.approvedVersionId &&
      view.item.state === 'active' &&
      !view.hidden &&
      (dataSourceId !== undefined || !view.item.dataSourceId),
  );
  const part = normaliseTitle(q ?? '');

  const names = await namesOf(
    db,
    views.flatMap((view) => [
      view.current.reviewerUserId,
      ...view.versions.map((version) => version.authorUserId),
    ]),
  );

  return views
    .map(({ item, sources, current, versions, hidden, needsReview }) => {
      const open = versions.filter(
        (version) => version.status === 'draft' || version.status === 'pending',
      );
      const waiting = open.find((version) => version.status === 'pending') ?? open[0];
      const approved = item.approvedVersionId ? current : undefined;
      const narrower =
        approved &&
        inUse
          .filter(
            (other) =>
              width(other.item) > width(item) &&
              sameName(other.item.type, other.current.title) ===
                sameName(item.type, approved.title),
          )
          .sort((a, b) => width(b.item) - width(a.item))[0];
      return {
        id: item.id,
        type: item.type,
        state: item.state,
        workspaceId: item.workspaceId,
        dataSourceId: item.dataSourceId,
        approvedVersionId: item.approvedVersionId,
        title: current.title,
        approvedByUserId: approved?.reviewerUserId ?? null,
        approvedByName: names.get(approved?.reviewerUserId ?? '') ?? null,
        approvedAt: approved?.reviewedAt ?? null,
        dataSourceName: item.dataSourceId ? (sources.get(item.dataSourceId)?.name ?? null) : null,
        openVersion: waiting
          ? {
              id: waiting.id,
              status: waiting.status,
              origin: waiting.origin,
              title: waiting.title,
              discoveryId: waiting.discoveryId,
              authorName: names.get(waiting.authorUserId ?? '') ?? null,
            }
          : null,
        /** The first line of what it means, for a list. */
        summary: current.body.trim().split('\n')[0]?.slice(0, 200) ?? '',
        /** Turned down with a note, so that it can be started again. */
        sentBack: current.status === 'rejected' && current.reviewNote !== null,
        hidden,
        needsReview,
        overriddenByItemId: narrower?.item.id ?? null,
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
 * What an answer may rest on (K5, K8): approved, not deprecated, not hidden from anyone, and not
 * overridden by a narrower scope.
 */
export async function retrievableKnowledge(
  db: Db,
  actor: Actor,
  workspaceId: string,
  dataSourceId?: string,
) {
  const found = await listKnowledge(db, actor, workspaceId, { dataSourceId });
  return (
    found
      .flatMap((entry) =>
        entry.approvedVersionId &&
        entry.state === 'active' &&
        !entry.hidden &&
        !entry.overriddenByItemId
          ? [{ ...entry, versionId: entry.approvedVersionId }]
          : [],
      )
      // Names of people, and what only the screens show, never go to a model.
      .map(({ approvedByName, summary, sentBack, openVersion, ...entry }) => ({
        ...entry,
        openVersion: openVersion && {
          id: openVersion.id,
          status: openVersion.status,
          origin: openVersion.origin,
          title: openVersion.title,
        },
      }))
  );
}

/**
 * Those of these versions that are not hidden from the actor now (K9): of the organization or of
 * this workspace, readable by them, and about no closed table or gone data source. `current` is
 * false once another version is in use or the item was deprecated.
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
  for (const { item, versions, hidden } of await presentAll(db, actor, items)) {
    if (hidden) continue;
    for (const version of versions) {
      if (version.hidden || !versionIds.includes(version.id)) continue;
      open.set(version.id, {
        itemId: item.id,
        title: version.title,
        approvedAt: wasApproved(version) ? version.reviewedAt : null,
        current: item.state === 'active' && item.approvedVersionId === version.id,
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
  const { workspaceId: at, deprecated, ...cited } = found;
  return cited;
}
