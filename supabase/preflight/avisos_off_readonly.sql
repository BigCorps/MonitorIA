-- MonitorIA Avisos — production READ-ONLY gate.
-- NO DDL, NO DML, NO migration repair, NO credit debits, NO API/provider calls.
-- Run against project xwejfayeackbrilipgrj; confirm identity independently.
-- A PASS here is necessary but NOT sufficient for installing SQL in production.
-- Run only with readonly role where supported. Never copy customer rows into reports.

-- 1. Version, expected prerequisites, and proof that the OFF schema is not installed.
select current_database() as database_name,
       current_setting('server_version') as postgres_version,
       current_user as execution_role,
       current_setting('lock_timeout') as session_lock_timeout,
       current_setting('statement_timeout') as session_statement_timeout;
with required(object_kind, object_name) as (
  values
    ('table','public.organizations'),('table','public.organization_members'),
    ('table','public.cameras'),
    ('table',concat('auth','.','users')),
    ('table',concat('auth','.','sessions')),
    ('table','public.intelligent_alerts'),('table','public.operational_alerts'),
    ('table','public.assistant_usage_events'),('table','public.assistant_allowances'),
    ('table','public.assistant_credit_purchases'),('table','public.assistant_credit_ledger'),
    ('function','private.is_org_member'),('function','private.has_org_role'),
    ('function','private.require_monitoria_service_role'),('function','public.current_session_meets_mfa_policy')
)
select object_kind,object_name,
       case when object_kind='table' then to_regclass(object_name) is not null
            else exists(
              select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
              where n.nspname=split_part(object_name,'.',1)
                and p.proname=split_part(object_name,'.',2)
            ) end as present
from required order by object_kind,object_name;

select object_name,to_regclass(object_name) is not null as already_present
from (values ('public.aviso_rules'),('public.aviso_dispatches'),('public.aviso_push_bindings'),
             ('public.aviso_organization_limits'),('public.aviso_recipient_consents'),
             ('private.aviso_runtime'),('private.aviso_push_devices'),('private.aviso_outbox'),
             ('private.aviso_gateway_requests')) as t(object_name)
order by object_name;

-- 2. Exact financial-helper body baseline. Six out of six must have exactly one
-- matching function body; any extra overload or different body requires review.
with expected(schema_name,proc_name,expected_md5) as (
 values
 ('private','reserve_assistant_interaction','b71e378c33fa90d233eccc5907eccd55'),
 ('private','assistant_balance_snapshot','223654649897263e00233088d826a33f'),
 ('private','complete_assistant_interaction','b2d6e64ea4698bf676a41dbd4bc74cb2'),
 ('private','release_assistant_interaction','d4e699e5120f06c39d41146eb55df1db'),
 ('public','expire_assistant_reservations','a5da8df21d55d8b1b71d08180a61aad6'),
 ('public','process_assistant_credit_expirations','9f6c927cf77bf6d1f0a263c2f788c8b8')
)
select e.schema_name||'.'||e.proc_name as function_name,
       count(p.oid) as matching_name_overloads,
       count(p.oid)=1 and coalesce(bool_and(md5(p.prosrc)=e.expected_md5 and p.prosecdef),false) as exact_body_and_security_definer_pass,
       string_agg(md5(p.prosrc),', ' order by p.oid) as actual_body_md5
from expected e
left join pg_namespace n on n.nspname=e.schema_name
left join pg_proc p on p.pronamespace=n.oid and p.proname=e.proc_name
group by e.schema_name,e.proc_name,e.expected_md5
order by function_name;

-- 3. Required types, memberships and source observation columns.
select to_regtype('public.organization_role') is not null as organization_role_enum,
       has_schema_privilege(current_user,'private','CREATE') as executor_can_create_in_private,
       has_schema_privilege(current_user,'public','CREATE') as executor_can_create_in_public;
with required(schema_name,table_name,column_name) as (
 values
 ('auth','sessions','id'),('auth','sessions','user_id'),
 ('public','intelligent_alerts','last_observed_at'),('public','intelligent_alerts','alert_code'),
 ('public','operational_alerts','last_observed_at'),('public','operational_alerts','alert_code'),
 ('public','assistant_usage_events','reserved_at'),('public','assistant_usage_events','reservation_expires_at'),
 ('public','assistant_credit_purchases','valid_until'),
 ('public','organization_members','user_id'),('public','organization_members','organization_id')
)
select r.schema_name||'.'||r.table_name||'.'||r.column_name as required_column,
       c.column_name is not null as present
from required r left join information_schema.columns c
  on c.table_schema=r.schema_name and c.table_name=r.table_name and c.column_name=r.column_name
order by required_column;

-- 4. Do not install the future activation migration. These versions must all be
-- ABSENT until an independently approved, versioned migration gate is performed.
select v.version,v.role,to_regclass(v.proof_table) is not null as schema_exists,
       exists(select 1 from supabase_migrations.schema_migrations m where m.version::text=v.version) as recorded_as_applied
from (values
 ('20261015163000','OFF phase-2 foundation','public.aviso_rules'),
 ('20261015232500','OFF durable backend','private.aviso_runtime'),
 ('20261015232501','FUTURE: DO NOT INSTALL','public.aviso_rules')
) as v(version,role,proof_table)
order by version;

-- 5. Current lock pressure is an observation, not a lock guarantee for a future
-- install. Approve a maintenance window and SET LOCAL timeouts separately.
select count(*) filter (where state='idle in transaction') as idle_in_transaction,
       count(*) filter (where wait_event_type='Lock') as lock_waiters,
       count(*) filter (where state='active' and pid<>pg_backend_pid()) as other_active_connections
from pg_stat_activity where datname=current_database();
