import type sql from 'mssql';
import type { ForeignKey, ObjectKind, SchemaColumn, SchemaObject } from '../types.ts';

const OBJECTS = `
  select o.object_id from sys.objects o
  where o.type in ('U', 'V', 'SN') and o.is_ms_shipped = 0`;

const comment = (object: string, column: string) => `
  (select cast(value as nvarchar(max)) from sys.extended_properties
   where class = 1 and name = 'MS_Description' and major_id = ${object} and minor_id = ${column})`;

const TABLES = `
  select o.object_id as id, s.name as [schema], o.name,
         case when o.type = 'V' then 'view' when o.type = 'SN' then 'synonym'
              when t.is_external = 1 then 'foreign_table' else 'table' end as kind,
         ${comment('o.object_id', '0')} as comment,
         case when o.type = 'U' then
           (select cast(sum(p.rows) as float) from sys.partitions p
            where p.object_id = o.object_id and p.index_id in (0, 1)) end as rowEstimate
  from sys.objects o
  join sys.schemas s on s.schema_id = o.schema_id
  left join sys.tables t on t.object_id = o.object_id
  where o.object_id in (${OBJECTS})
  order by s.name, o.name`;

const COLUMNS = `
  select c.object_id as id, c.name, c.is_nullable as nullable,
         type_name(c.user_type_id) + case
           when type_name(c.user_type_id) in ('decimal', 'numeric')
             then concat('(', c.precision, ',', c.scale, ')')
           when type_name(c.user_type_id) in ('char', 'varchar', 'binary', 'varbinary')
             then concat('(', iif(c.max_length = -1, 'max', cast(c.max_length as varchar(10))), ')')
           when type_name(c.user_type_id) in ('nchar', 'nvarchar')
             then concat('(', iif(c.max_length = -1, 'max', cast(c.max_length / 2 as varchar(10))), ')')
           else '' end as dataType,
         ${comment('c.object_id', 'c.column_id')} as comment
  from sys.columns c
  where c.object_id in (${OBJECTS})
  order by c.object_id, c.column_id`;

const PRIMARY_KEYS = `
  select i.object_id as id, c.name
  from sys.indexes i
  join sys.index_columns k on k.object_id = i.object_id and k.index_id = i.index_id
  join sys.columns c on c.object_id = k.object_id and c.column_id = k.column_id
  where i.is_primary_key = 1
  order by i.object_id, k.key_ordinal`;

const FOREIGN_KEYS = `
  select f.parent_object_id as id, f.object_id as keyId, f.name,
         s.name as referencedSchema, r.name as referencedTable,
         c.name as [column], rc.name as referencedColumn
  from sys.foreign_keys f
  join sys.foreign_key_columns k on k.constraint_object_id = f.object_id
  join sys.columns c on c.object_id = k.parent_object_id and c.column_id = k.parent_column_id
  join sys.columns rc
    on rc.object_id = k.referenced_object_id and rc.column_id = k.referenced_column_id
  join sys.objects r on r.object_id = f.referenced_object_id
  join sys.schemas s on s.schema_id = r.schema_id
  order by f.parent_object_id, f.name, k.constraint_column_id`;

type Row<T> = T & { id: number };
type TableRow = Row<{
  schema: string;
  name: string;
  kind: ObjectKind;
  comment: string | null;
  rowEstimate: number | null;
}>;
type KeyRow = Row<
  Pick<ForeignKey, 'name' | 'referencedSchema' | 'referencedTable'> & {
    keyId: number;
    column: string;
    referencedColumn: string;
  }
>;

export async function readSchema(request: () => sql.Request): Promise<SchemaObject[]> {
  const read = async <T>(query: string) => [...(await request().query<T>(query)).recordset];
  const tables = await read<TableRow>(TABLES);
  const columns = await read<Row<SchemaColumn>>(COLUMNS);
  const primaryKeys = await read<Row<{ name: string }>>(PRIMARY_KEYS);
  const foreignKeys = await read<KeyRow>(FOREIGN_KEYS);

  const objects = new Map<number, SchemaObject>(
    tables.map(({ id, ...table }) => [
      id,
      { ...table, columns: [], primaryKey: [], foreignKeys: [] },
    ]),
  );
  for (const { id, ...column } of columns) objects.get(id)?.columns.push(column);
  for (const { id, name } of primaryKeys) objects.get(id)?.primaryKey.push(name);

  const keys = new Map<number, ForeignKey>();
  for (const { id, keyId, column, referencedColumn, ...key } of foreignKeys) {
    const object = objects.get(id);
    if (!object) continue;
    let found = keys.get(keyId);
    if (!found) {
      found = { ...key, columns: [], referencedColumns: [] };
      keys.set(keyId, found);
      object.foreignKeys.push(found);
    }
    found.columns.push(column);
    found.referencedColumns.push(referencedColumn);
  }
  return [...objects.values()];
}
