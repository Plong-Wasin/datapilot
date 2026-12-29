import type pg from 'pg';
import type { WritePrivilege } from '../types.ts';

const USER_SCHEMA = `n.nspname not in ('pg_catalog', 'information_schema')
  and n.nspname !~ '^pg_(toast|temp)'`;

// Every role the user belongs to counts, inherited or not: it can SET ROLE to any of them.
const QUERY = `
with me as (select rolsuper from pg_roles where rolname = current_user),
roles as (
  select oid, rolname, rolsuper, rolcreaterole, rolcreatedb from pg_roles
  where pg_has_role(current_user, oid, 'MEMBER') and not (select rolsuper from me)
),
relations as (
  select c.oid, c.relowner, format('%I.%I', n.nspname, c.relname) as name
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p', 'v', 'm', 'f') and ${USER_SCHEMA}
),
found (kind, privilege, object) as (
  select 'superuser', current_user::text, null::text from me where rolsuper
  union all select 'superuser', rolname, null from roles where rolsuper
  union all select 'role_create', 'CREATEROLE', null from roles where rolcreaterole
  union all select 'database_create', 'CREATEDB', null from roles where rolcreatedb
  union all select 'role_membership', rolname, null from roles
    where rolname in ('pg_write_all_data', 'pg_write_server_files', 'pg_execute_server_program',
                      'pg_signal_backend', 'pg_maintain', 'pg_create_subscription')
  union all select 'table_grant', p, t.name
    from roles r, relations t, unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
    where has_table_privilege(r.oid, t.oid, p)
      or case when p in ('INSERT', 'UPDATE') then has_any_column_privilege(r.oid, t.oid, p) end
  union all select 'table_grant', 'OWNER', t.name from roles r join relations t on t.relowner = r.oid
  union all select 'schema_create', 'CREATE', n.nspname from roles r, pg_namespace n
    where n.nspname !~ '^pg_(toast|temp)' and has_schema_privilege(r.oid, n.oid, 'CREATE')
  union all select 'schema_create', 'OWNER', n.nspname
    from roles r join pg_namespace n on n.nspowner = r.oid where ${USER_SCHEMA}
  union all select 'database_create', 'CREATE', current_database() from roles r
    where has_database_privilege(r.oid, current_database(), 'CREATE')
  union all select 'database_create', 'OWNER', d.datname
    from roles r join pg_database d on d.datdba = r.oid where d.datname = current_database()
)
select distinct on (kind, privilege) kind, privilege, object from found
order by kind, privilege, object`;

/** What would let this credential write (D3). TEMP through PUBLIC is allowed. */
export async function findWritePrivileges(client: pg.Client): Promise<WritePrivilege[]> {
  const { rows } = await client.query<WritePrivilege>(QUERY);
  return rows;
}
