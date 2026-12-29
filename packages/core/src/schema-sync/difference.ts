import type { SchemaColumn, SchemaObject } from '@datapilot/connectors';

type TableName = { schema: string; name: string };
type ColumnShape = { dataType: string; nullable: boolean };

export type SchemaDifference = {
  added: TableName[];
  removed: TableName[];
  changed: (TableName & {
    kind?: { from: string; to: string };
    addedColumns: string[];
    removedColumns: string[];
    changedColumns: { name: string; from: ColumnShape; to: ColumnShape }[];
    keysChanged: boolean;
  })[];
};

const key = ({ schema, name }: TableName) => JSON.stringify([schema, name]);
const named = ({ schema, name }: TableName) => ({ schema, name });
const shape = ({ dataType, nullable }: SchemaColumn) => ({ dataType, nullable });
// Spelled out field by field: a stored snapshot comes back with its object keys in another order.
const keys = ({ primaryKey, foreignKeys }: SchemaObject) =>
  JSON.stringify([
    primaryKey,
    [...foreignKeys]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((fk) => [
        fk.name,
        fk.columns,
        fk.referencedSchema,
        fk.referencedTable,
        fk.referencedColumns,
      ]),
  ]);

export function compareSchemas(before: SchemaObject[], after: SchemaObject[]): SchemaDifference {
  const old = new Map(before.map((object) => [key(object), object]));
  const current = new Set(after.map(key));
  const difference: SchemaDifference = {
    added: after.filter((object) => !old.has(key(object))).map(named),
    removed: before.filter((object) => !current.has(key(object))).map(named),
    changed: [],
  };
  for (const object of after) {
    const previous = old.get(key(object));
    if (!previous) continue;
    const oldColumns = new Map(previous.columns.map((column) => [column.name, column]));
    const newNames = new Set(object.columns.map((column) => column.name));
    const change = {
      ...named(object),
      ...(previous.kind === object.kind ? {} : { kind: { from: previous.kind, to: object.kind } }),
      addedColumns: object.columns.filter((c) => !oldColumns.has(c.name)).map((c) => c.name),
      removedColumns: previous.columns.filter((c) => !newNames.has(c.name)).map((c) => c.name),
      changedColumns: object.columns.flatMap((column) => {
        const was = oldColumns.get(column.name);
        if (!was || (was.dataType === column.dataType && was.nullable === column.nullable)) {
          return [];
        }
        return [{ name: column.name, from: shape(was), to: shape(column) }];
      }),
      keysChanged: keys(previous) !== keys(object),
    };
    const columns = [change.addedColumns, change.removedColumns, change.changedColumns];
    if (change.kind || change.keysChanged || columns.some((list) => list.length > 0)) {
      difference.changed.push(change);
    }
  }
  return difference;
}
