import type sql from 'mssql';
import type { WritePrivilege } from '../types.ts';

const WRITES = `'INSERT', 'UPDATE', 'DELETE', 'ALTER', 'CONTROL', 'TAKE OWNERSHIP'`;

const USER_OBJECT = `o.type in ('U', 'V', 'SN') and o.is_ms_shipped = 0`;

// The user, `public` and every role the user is in, however deeply.
const PRINCIPALS = `select principal_id from sys.user_token union all select 0`;

const list = (...names: string[]) => names.map((name) => `(N'${name}')`).join(', ');

const SERVER_ROLES = list(
  'securityadmin',
  'serveradmin',
  'setupadmin',
  'processadmin',
  'diskadmin',
  'bulkadmin',
  'dbcreator',
);
const DATABASE_ROLES = list(
  'db_owner',
  'db_datawriter',
  'db_ddladmin',
  'db_securityadmin',
  'db_accessadmin',
);

const kind = (column: string) => `case
  when ${column} like 'IMPERSONATE%' then 'impersonate'
  when ${column} in ('CREATE ROLE', 'CREATE USER', 'ALTER ANY ROLE', 'ALTER ANY USER',
                     'ALTER ANY LOGIN', 'ALTER ANY SERVER ROLE') then 'role_create'
  when ${column} in ('CREATE DATABASE', 'CREATE ANY DATABASE', 'ALTER ANY DATABASE')
    then 'database_create'
  when ${column} like 'CREATE%' then 'schema_create'
  when ${column} in ('INSERT', 'UPDATE', 'DELETE') then 'table_grant'
  else 'administration' end`;

const DANGEROUS = (column: string) => `(${column} like 'ALTER%' or ${column} like 'CONTROL%'
  or ${column} like 'CREATE%' or ${column} like 'IMPERSONATE%'
  or ${column} in ('INSERT', 'UPDATE', 'DELETE', 'TAKE OWNERSHIP', 'SHUTDOWN', 'UNSAFE ASSEMBLY',
                   'ADMINISTER BULK OPERATIONS', 'AUTHENTICATE SERVER', 'EXTERNAL ACCESS ASSEMBLY'))`;

const QUERY = `
select distinct kind, privilege, min(object) as object from (
  select 'superuser' as kind, N'sysadmin' as privilege, cast(null as nvarchar(600)) as object
    where is_srvrolemember('sysadmin') = 1
  union all select 'role_membership', name, null from (values ${SERVER_ROLES}) r(name)
    where is_srvrolemember(name) = 1
  union all select 'role_membership', name, null from (values ${DATABASE_ROLES}) r(name)
    where is_rolemember(name) = 1
  union all select ${kind('permission_name')}, permission_name, null
    from fn_my_permissions(null, 'SERVER') where ${DANGEROUS('permission_name')}
  union all select ${kind('permission_name')}, permission_name, null
    from fn_my_permissions(null, 'DATABASE') where ${DANGEROUS('permission_name')}
  union all select 'table_grant', p.permission_name, s.name
    from sys.schemas s cross apply fn_my_permissions(quotename(s.name), 'SCHEMA') p
    where p.permission_name in (${WRITES}) and s.name not in ('sys', 'INFORMATION_SCHEMA')
      -- Each fixed role owns an empty schema of its own name, which its members then "control".
      and not (s.schema_id between 16384 and 16399
               and not exists (select 1 from sys.objects o where o.schema_id = s.schema_id))
  -- Tables are read from the catalog in one pass: asking about each in turn costs seconds on a
  -- large database. DENY is not subtracted, so a finding can only be reported, never missed.
  union all select 'table_grant', p.permission_name collate database_default,
      s.name + N'.' + o.name
    from sys.database_permissions p
    join sys.objects o on o.object_id = p.major_id
    join sys.schemas s on s.schema_id = o.schema_id
    where p.class = 1 and p.state in ('G', 'W') and p.permission_name in (${WRITES})
      and ${USER_OBJECT} and p.grantee_principal_id in (${PRINCIPALS})
  union all select 'table_grant', N'OWNER', s.name + N'.' + o.name
    from sys.objects o join sys.schemas s on s.schema_id = o.schema_id
    where ${USER_OBJECT} and coalesce(o.principal_id, s.principal_id) in (${PRINCIPALS})
  union all select 'impersonate', N'IMPERSONATE', name from sys.database_principals
    where type in ('S', 'U') and name <> user_name()
      and has_perms_by_name(name, 'USER', 'IMPERSONATE') = 1
  -- Read from the login's own grants. Asking about every login on the server takes locks that
  -- deadlock with another session's DROP LOGIN.
  union all select 'impersonate', permission_name collate database_default, suser_name(major_id)
    from sys.server_permissions
    where class = 101 and state in ('G', 'W')
      and permission_name in ('IMPERSONATE', 'CONTROL', 'ALTER')
      and grantee_principal_id in (select principal_id from sys.login_token union all select 2)
) found
group by kind, privilege
order by kind, privilege`;

/** What would let this credential write (D3). */
export async function findWritePrivileges(request: sql.Request): Promise<WritePrivilege[]> {
  const { recordset } = await request.query<WritePrivilege>(QUERY);
  return [...recordset];
}
