-- Run in psql on an isolated database at the immediately preceding migration.
-- This test does not call claim RPCs or write permits.
\set ON_ERROR_STOP on
begin;
create temp table before_queue on commit drop as
select oid,proname,prosrc,proacl,proowner,proconfig,prosecdef,provolatile
from pg_proc where oid in (
 'public.pdv_legacy_multipart_source_v1(uuid,uuid,text,text)'::regprocedure,
 'public.claim_legacy_pdv_contextual_review_v1(uuid,uuid,uuid,text)'::regprocedure
);
\ir ../../supabase/migrations/20261223003400_pdv_queue_statement_reuse.sql
do $test$
declare
  r record;
  original text;
begin
  if (select count(*) from before_queue) <> 2 then raise exception 'missing baseline'; end if;
  for r in select b.*,p.prosrc as updated from before_queue b left join pg_proc p using(oid)
  where (p.proacl,p.proowner,p.proconfig,p.prosecdef,p.provolatile)
    is not distinct from (b.proacl,b.proowner,b.proconfig,b.prosecdef,b.provolatile) loop
    if r.proname='pdv_legacy_multipart_source_v1' then
      original := replace(replace(r.updated,$fragment$join public.billing_accounts b on b.organization_id=p_org
 -- Read the scoped policy once per matching account and terminal in this statement.
 cross join lateral (select private.pdv_module_policy(b.metadata,p_module,t.camera_id) as policy offset 0) mp$fragment$,'join public.billing_accounts b on b.organization_id=p_org'),
       'mp.policy','private.pdv_module_policy(b.metadata,p_module,t.camera_id)');
    else
      original := replace(r.updated,$fragment$with recovery_log as materialized (
 select organization_id,entity_id,entity_type,action,actor_user_id from public.audit_logs
 where organization_id=p_org and entity_type='pdv_sale_clip' and action='syndata_u2_review_recovery_20261222' and actor_user_id is null
 )
 select 1 from public.pdv_sale_clips recovered join recovery_log recovery$fragment$,
       'select 1 from public.pdv_sale_clips recovered join public.audit_logs recovery');
    end if;
    if original is distinct from r.prosrc or r.updated=r.prosrc then raise exception 'unexpected diff %',r.proname; end if;
    delete from before_queue where oid=r.oid;
  end loop;
  if exists(table before_queue) then raise exception 'function identity or privileges changed'; end if;
end
$test$;
rollback;
