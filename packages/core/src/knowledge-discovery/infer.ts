// Relationships that names and types suggest but the database does not declare. No model.
import type { SchemaColumn, SchemaObject } from '@datapilot/connectors';

type Side = { schema: string; table: string; columns: string[] };
export type InferredRelationship = {
  from: Side;
  to: Side;
  /** The column carries the table's name, not only the key's. */
  named: boolean;
  score: number;
};

const plain = (name: string) => name.toLowerCase().replaceAll('_', '');

const singular = (name: string) => {
  if (name.endsWith('ies')) return `${name.slice(0, -3)}y`;
  if (/(ss|x|ch|sh)es$/.test(name)) return name.slice(0, -2);
  return name.endsWith('s') && !name.endsWith('ss') ? name.slice(0, -1) : name;
};

/** Whether the column's name starts with the table's. */
const namedAfter = (column: string, table: string) =>
  plain(column).startsWith(singular(plain(table)));

type Target = { object: SchemaObject; key: SchemaColumn };

function link(source: SchemaObject, column: SchemaColumn, { object, key }: Target) {
  if (object === source && column.name === key.name) return undefined;
  if (column.dataType.toLowerCase() !== key.dataType.toLowerCase()) return undefined;
  const table = plain(object.name);
  const named = [singular(table) + plain(key.name), table + plain(key.name)].includes(
    plain(column.name),
  );
  // `id` alone says nothing about which table is meant.
  const sameKey = plain(column.name) === plain(key.name) && plain(key.name) !== 'id';
  if (!named && !sameKey) return undefined;
  const owner = named || namedAfter(column.name, object.name);
  // A table's own key points elsewhere only when it is plainly the other table's.
  const ownKey = source.primaryKey.length === 1 && source.primaryKey[0] === column.name;
  if (ownKey && (!owner || namedAfter(column.name, source.name))) return undefined;
  const declaredBack = object.foreignKeys.some(
    (fk) =>
      fk.referencedSchema === source.schema &&
      fk.referencedTable === source.name &&
      fk.referencedColumns.includes(column.name),
  );
  if (declaredBack) return undefined;
  return { object, key, named, owner };
}

/** Ranked, the likeliest first. Single-column primary keys only. */
export function inferRelationships(objects: SchemaObject[]): InferredRelationship[] {
  const targets: Target[] = objects.flatMap((object) => {
    const [name, ...more] = object.primaryKey;
    const key = object.columns.find((column) => column.name === name);
    return key && more.length === 0 ? [{ object, key }] : [];
  });
  const found: InferredRelationship[] = [];
  for (const source of objects) {
    const declared = new Set(source.foreignKeys.flatMap((fk) => fk.columns));
    for (const column of source.columns) {
      if (declared.has(column.name)) continue;
      let matches = targets.flatMap((target) => link(source, column, target) ?? []);
      if (matches.some((match) => match.owner)) matches = matches.filter((match) => match.owner);
      for (const { object, key, named, owner } of matches) {
        const score =
          (named ? 3 : owner ? 2 : 1) -
          (object.schema === source.schema ? 0 : 0.5) -
          (matches.length > 1 ? 1 : 0);
        found.push({
          from: { schema: source.schema, table: source.name, columns: [column.name] },
          to: { schema: object.schema, table: object.name, columns: [key.name] },
          named,
          score,
        });
      }
    }
  }
  return found.sort((a, b) => b.score - a.score);
}
