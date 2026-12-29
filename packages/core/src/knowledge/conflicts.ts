// Approved knowledge that disagrees, found by rule when it is read: nothing is stored and no model
// is asked. It errs towards silence, since a wrong alarm costs more than a missed one.
import { type SchemaObject, sqlShape } from '@datapilot/connectors';
import type {
  KnowledgeConflict,
  KnowledgeConflicts,
  KnowledgeOverride,
} from '@datapilot/contracts';
import { dataSources } from '@datapilot/db';
import { inArray } from 'drizzle-orm';
import type { Actor } from '../access/access.ts';
import { allowedObjects, type DataDeps, DIALECTS } from '../data-sources/index.ts';
import { entriesOf, type KnowledgeView, readKnowledge } from './read.ts';

type Entry = ReturnType<typeof entriesOf>[number];

const isInUse = (entry: Entry) =>
  !!entry.approvedVersionId && entry.state === 'active' && !entry.hidden && !entry.notUsed;

/** What one list says is overridden in it, added to `into` once for each pair of items. */
function collectOverrides(entries: Entry[], into: Map<string, KnowledgeOverride>) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  for (const wider of entries.filter(isInUse)) {
    const narrower = byId.get(wider.overriddenByItemId ?? '');
    const key = JSON.stringify([narrower?.id, wider.id]);
    if (!narrower || into.has(key)) continue;
    into.set(key, {
      item: { itemId: narrower.id, title: narrower.title },
      overrides: { itemId: wider.id, title: wider.title },
      dataSourceId: narrower.dataSourceId,
    });
  }
}

/** A name without case, spacing and punctuation. */
const bare = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{Z}\p{Cf}\s]/gu, '');

const script = (text: string) => (/\p{Script=Thai}/u.test(text) ? 'thai' : 'other');

/**
 * What a title calls its item. In "Net sales (ยอดขายสุทธิ)" the brackets hold another name of it.
 * The part before them is a name too only when the brackets translate or abbreviate it: in
 * "Orders (online)" they narrow it, and it is not "Orders".
 */
function names(title: string) {
  const whole = bare(title);
  const [, outer = '', inner = ''] = /^(.*?)\(([^()]+)\)\s*$/.exec(title) ?? [];
  const initials = outer
    .split(/[\s_-]+/)
    .map((word) => word.charAt(0))
    .join('');
  const another =
    bare(inner) !== '' && (script(inner) !== script(outer) || bare(inner) === bare(initials));
  return { whole, also: [bare(inner), ...(another ? [bare(outer)] : [])].filter(Boolean) };
}

function sameName(one: string, other: string) {
  const a = names(one);
  const b = names(other);
  return a.whole === b.whole || a.also.includes(b.whole) || b.also.includes(a.whole);
}

type Side = { schema: string; table: string; columns: string[] };
type Relationship = { from: Side; to: Side };

/** The same whichever end it is written from, and in whatever order. */
const joinOf = ({ from, to }: Relationship) =>
  from.columns
    .map((column, at) =>
      [`${from.schema}.${from.table}.${column}`, `${to.schema}.${to.table}.${to.columns[at]}`]
        .sort()
        .join(' = '),
    )
    .sort();

const tablesOf = ({ from, to }: Relationship) =>
  JSON.stringify([`${from.schema}.${from.table}`, `${to.schema}.${to.table}`].sort());

const sameSet = (one: string[], other: string[]) =>
  JSON.stringify([...one].sort()) === JSON.stringify([...other].sort());

/**
 * The keys the database declares, as joins. A key to a table outside `objects` is left out, so
 * that a closed table is never named.
 */
function declaredKeys(objects: SchemaObject[]) {
  const open = new Set(objects.map((object) => `${object.schema}.${object.name}`));
  return objects.flatMap((object) =>
    object.foreignKeys
      .filter((key) => open.has(`${key.referencedSchema}.${key.referencedTable}`))
      .map((key) => ({
        table: `${object.schema}.${object.name}`,
        columns: key.columns,
        join: joinOf({
          from: { schema: object.schema, table: object.name, columns: key.columns },
          to: {
            schema: key.referencedSchema,
            table: key.referencedTable,
            columns: key.referencedColumns,
          },
        }),
      })),
  );
}

const pairs = <T>(all: T[]) =>
  all.flatMap((one, at) => all.slice(at + 1).map((other) => [one, other] as const));

/**
 * The conflicts among what is in use and the actor may see, by data source. A conflict with an
 * item the actor cannot see is not mentioned.
 */
export async function findKnowledgeConflicts(
  deps: DataDeps,
  actor: Actor,
  workspaceId: string,
): Promise<KnowledgeConflicts> {
  return conflictsOf(deps, await readKnowledge(deps.db, actor, workspaceId));
}

/** The same, for a caller that has read the whole workspace already. */
export async function conflictsOf(
  deps: DataDeps,
  views: KnowledgeView[],
): Promise<KnowledgeConflicts> {
  const { db } = deps;
  const all = entriesOf(views);
  const sourceIds = [
    ...new Set(all.flatMap((entry) => (entry.hidden ? [] : (entry.dataSourceId ?? [])))),
  ];
  const sources = sourceIds.length
    ? await db.select().from(dataSources).where(inArray(dataSources.id, sourceIds))
    : [];
  const conflicts: KnowledgeConflict[] = [];
  const overrides = new Map<string, KnowledgeOverride>();
  collectOverrides(all, overrides);

  for (const source of sources) {
    const entries = entriesOf(views, source.id);
    collectOverrides(entries, overrides);
    const inUse = entries.filter(
      (entry) => isInUse(entry) && !entry.overriddenByItemId && entry.dataSourceId === source.id,
    );
    const items = inUse.flatMap((entry) => {
      const version = views
        .find((view) => view.item.id === entry.id)
        ?.versions.find((each) => each.id === entry.approvedVersionId);
      return version
        ? [{ itemId: entry.id, versionId: version.id, title: entry.title, entry, version }]
        : [];
    });
    type Item = (typeof items)[number];
    const found = (...of: Item[]) => ({
      dataSourceId: source.id,
      items: of.map(({ itemId, versionId, title }) => ({ itemId, versionId, title })),
    });

    const metrics = items.filter(
      (item) => item.entry.type === 'metric' && (item.version.details as { sql?: string }).sql,
    );
    const options = { dialect: DIALECTS[source.type], parser: deps.parser };
    for (const [one, other] of pairs(metrics)) {
      if (!sameName(one.title, other.title)) continue;
      const sql = [one, other].map((item) => (item.version.details as { sql: string }).sql);
      const [a, b] = await Promise.all(sql.map((each) => sqlShape(each, options)));
      if (a !== undefined && b !== undefined && a !== b) {
        conflicts.push({ ...found(one, other), reason: 'metric_sql', differs: { sql } });
      }
    }

    const relationships = items
      .filter((item) => item.entry.type === 'relationship')
      .map((item) => {
        const details = item.version.details as Relationship;
        return { ...item, details, join: joinOf(details) };
      });
    if (relationships.length === 0) continue;
    const objects = await allowedObjects(db, source.id);
    const keys = declaredKeys(objects);
    const declared = (join: string[]) => keys.some((key) => sameSet(key.join, join));

    for (const [one, other] of pairs(relationships)) {
      if (tablesOf(one.details) !== tablesOf(other.details)) continue;
      // Two keys of the database between two tables are two joins, and both are true.
      if (sameSet(one.join, other.join) || (declared(one.join) && declared(other.join))) continue;
      conflicts.push({
        ...found(one, other),
        reason: 'relationship_columns',
        differs: { joins: [one.join, other.join] },
      });
    }

    for (const relationship of relationships) {
      const { from } = relationship.details;
      const table = `${from.schema}.${from.table}`;
      const primary = objects.find((each) => `${each.schema}.${each.name}` === table)?.primaryKey;
      // Written from the referenced side, a key of these columns elsewhere says nothing.
      if (declared(relationship.join) || sameSet(primary ?? [], from.columns)) continue;
      const elsewhere = keys.filter(
        (key) => key.table === table && sameSet(key.columns, from.columns),
      );
      if (elsewhere.length === 0) continue;
      conflicts.push({
        ...found(relationship),
        reason: 'foreign_key',
        differs: { joins: [relationship.join], declared: elsewhere.flatMap((key) => key.join) },
      });
    }
  }
  return { conflicts, overrides: [...overrides.values()] };
}
