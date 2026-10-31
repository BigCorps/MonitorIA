-- READ ONLY catalog fingerprint of the cross-zone dependency closure. No data, no DDL.
-- Run on production (SQL editor / psql) and on the clone; outputs must be identical for the
-- tables listed in README.md before any installation. Compare with production-closure-fingerprint-*.txt.
with t as (select c.oid, c.relname from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in ('r','p') and c.relname = any(array['agents','analysis_jobs','analysis_routing_decisions','camera_plan_catalog','camera_profiles','camera_staff_profiles','camera_zones','cameras','capture_sessions','event_ingestions','events','interaction_groups','operational_sessions','organizations','pdv_legal_camera_bindings','pdv_legal_sale_items','pdv_legal_sale_records','pdv_temporal_gates','pdv_temporal_sessions','pdv_temporal_upload_reservations','person_memory_instances','recording_sessions','sales_operators','sales_trial_invites','sites','storage_assets','trial_runs','vip_plan_catalog','vip_projects'])),
o as (
 select t.relname, 'col' k, a.attname n, format_type(a.atttypid,a.atttypmod)||'|'||coalesce(pg_get_expr(d.adbin,d.adrelid),'')||'|'||a.attnotnull||'|'||a.attidentity::text||a.attgenerated::text||'|'||coalesce(a.attacl::text,'') v from t join pg_attribute a on a.attrelid=t.oid and a.attnum>0 and not a.attisdropped left join pg_attrdef d on d.adrelid=t.oid and d.adnum=a.attnum
 union all select t.relname,'con',c.conname,pg_get_constraintdef(c.oid) from t join pg_constraint c on c.conrelid=t.oid
 union all select t.relname,'idx',i.relname,pg_get_indexdef(i.oid) from t join pg_index x on x.indrelid=t.oid join pg_class i on i.oid=x.indexrelid
 union all select t.relname,'rls','-',c.relrowsecurity||'/'||c.relforcerowsecurity from t join pg_class c on c.oid=t.oid
 union all select t.relname,'acl','-',coalesce((select string_agg(x, ',' order by x) from unnest(c.relacl::text[]) x),'') from t join pg_class c on c.oid=t.oid
 union all select t.relname,'pol',p.polname,p.polpermissive::text||'|'||p.polcmd::text||'|'||(select string_agg(r::regrole::text,',' order by r::regrole::text) from unnest(p.polroles) r)||'|'||coalesce(pg_get_expr(p.polqual,p.polrelid),'')||'|'||coalesce(pg_get_expr(p.polwithcheck,p.polrelid),'') from t join pg_policy p on p.polrelid=t.oid
 union all select t.relname,'trg',g.tgname,pg_get_triggerdef(g.oid)||'|'||g.tgenabled::text from t join pg_trigger g on g.tgrelid=t.oid and not g.tgisinternal
)
select string_agg(relname||':'||k||':'||cnt||':'||left(h,8), ' ' order by relname,k) from (select relname,k,count(*) cnt,md5(string_agg(n||'='||v, ';' order by n)) h from o group by relname,k) s;
