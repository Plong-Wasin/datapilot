import type pg from 'pg';
import type { ForeignKey, ObjectKind, SchemaColumn, SchemaObject } from '../types.ts';

// Only what the credential may read.
const OBJECTS = `
  select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p', 'v', 'm', 'f') and not c.relispartition
    and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_(toast|temp)'
    and has_schema_privilege(n.oid, 'USAGE') and has_any_column_privilege(c.oid, 'SELECT')`;

const TABLES = `
  select c.oid, n.nspname as schema, c.relname as name, c.relkind as kind,
         obj_description(c.oid, 'pg_class') as comment,
         case when c.relkind in ('r', 'p', 'm', 'f') and c.reltuples >= 0
              then c.reltuples::float8 end as "rowEstimate"
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.oid in (${OBJECTS})
  order by 2, 3`;

const COLUMNS = `
  select a.attrelid as oid, a.attname as name, format_type(a.atttypid, a.atttypmod) as "dataType",
         not a.attnotnull as nullable, col_description(a.attrelid, a.attnum) as comment
  from pg_attribute a
  where a.attrelid in (${OBJECTS}) and a.attnum > 0 and not a.attisdropped
    and has_column_privilege(a.attrelid, a.attnum, 'SELECT')
  order by a.attrelid, a.attnum`;

const names = (relation: string, keys: string) => `
  (select json_agg(a.attname order by k.position)
   from unnest(${keys}) with ordinality k(attnum, position)
   join pg_attribute a on a.attrelid = ${relation} and a.attnum = k.attnum)`;

const KEYS = `
  select con.conrelid as oid, con.contype as type, con.conname as name,
         n.nspname as "referencedSchema", r.relname as "referencedTable",
         ${names('con.conrelid', 'con.conkey')} as columns,
         ${names('con.confrelid', 'con.confkey')} as "referencedColumns"
  from pg_constraint con
  left join pg_class r on r.oid = con.confrelid
  left join pg_namespace n on n.oid = r.relnamespace
  where con.contype in ('p', 'f') and con.conrelid in (${OBJECTS})
    and con.conparentid = 0
  order by con.conrelid, con.conname`;

const KINDS: Record<string, ObjectKind> = {
  r: 'table',
  p: 'table',
  v: 'view',
  m: 'view',
  f: 'foreign_table',
};

type Row<T> = T & { oid: number };
type TableRow = Row<{
  schema: string;
  name: string;
  kind: string;
  comment: string | null;
  rowEstimate: number | null;
}>;
type KeyRow = Row<ForeignKey & { type: 'p' | 'f' }>;

export async function readSchema(client: pg.Client): Promise<SchemaObject[]> {
  const tables = await client.query<TableRow>(TABLES);
  const columns = await client.query<Row<SchemaColumn>>(COLUMNS);
  const keys = await client.query<KeyRow>(KEYS);

  const objects = new Map<number, SchemaObject>(
    tables.rows.map(({ oid, kind, ...table }) => [
      oid,
      { ...table, kind: KINDS[kind] ?? 'table', columns: [], primaryKey: [], foreignKeys: [] },
    ]),
  );
  for (const { oid, ...column } of columns.rows) objects.get(oid)?.columns.push(column);
  for (const { oid, type, ...key } of keys.rows) {
    const object = objects.get(oid);
    if (!object) continue;
    if (type === 'p') object.primaryKey = key.columns;
    else object.foreignKeys.push(key);
  }
  return [...objects.values()];
}
