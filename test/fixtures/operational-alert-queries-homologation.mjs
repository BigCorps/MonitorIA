import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
const here = new URL('./',import.meta.url);
const read = n=>readFileSync(new URL(n,here),'utf8');
// Synthetic schema for the complete operational alert RPC. Health and fiscal helper
// dependencies are isolated stubs; the upsert is the production body at review time.
const migration=read('../../supabase/migrations/20261218165027_optimize_operational_alert_queries.sql');
const rollback=read('../../supabase/rollback/rollback_20261218165027_optimize_operational_alert_queries.sql');
const definition = (sql) => {
 const start=sql.indexOf('CREATE OR REPLACE FUNCTION public.refresh_operational_alerts_v1');
 const end=sql.indexOf('$function$;',start)+11;
 assert.ok(start>=0 && end>start);
 return sql.slice(start,end);
};
const original=definition(rollback), candidate=definition(migration);
const db=new PGlite();
const uuid = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const o1=uuid(1),o2=uuid(2),s1=uuid(11),s2=uuid(12),a1=uuid(21),a2=uuid(22),a3=uuid(23),a4=uuid(24),a5=uuid(25),c1=uuid(31),c2=uuid(32),c3=uuid(33);
let tests=0;
const pass = label => { tests++;console.log('APROVADO',label) };
const sql = `
create schema private; create schema auth;
create role service_role; create role anon; create role authenticated;
create function auth.role() returns text language sql stable as $$select current_setting('request.jwt.claim.role',true)$$;
create function private.vip_mosaic_health_cycle_fresh() returns boolean language sql as $$select current_setting('test.mosaic',true)='on'$$;
create function private.refresh_pdv_sync_health_v1() returns void language sql as $$select$$;
create type public.analysis_job_status as enum ('queued','processing','completed','failed');
create table public.agents (id uuid primary key, organization_id uuid not null, site_id uuid, name text, status text, last_heartbeat_at timestamptz, created_at timestamptz, android_private boolean default false, android_conventional boolean default false, platform text, version text);
create table public.cameras (id uuid primary key, organization_id uuid, site_id uuid, name text, source_kind text, status text, last_seen_at timestamptz, created_at timestamptz);
create table public.agent_health (id uuid default gen_random_uuid(), organization_id uuid not null, agent_id uuid not null references public.agents(id), queued_events integer, recorded_at timestamptz not null);
create index agent_health_agent_time_idx on public.agent_health(agent_id,recorded_at desc);
create table public.analysis_jobs (id uuid default gen_random_uuid(), organization_id uuid, camera_id uuid, status public.analysis_job_status, created_at timestamptz, last_error text);
create index analysis_jobs_status_idx on public.analysis_jobs(status,created_at);
create table public.vip_mosaic_operation_requests(agent_id uuid, organization_id uuid);
create table public.vip_mosaic_tiles(camera_id uuid,organization_id uuid,group_id uuid);
create table public.vip_mosaic_groups(id uuid,organization_id uuid,agent_id uuid,active boolean);
create table public.clip_generation_requests(organization_id uuid,camera_id uuid,status text,updated_at timestamptz,error_code text);
create table public.ai_cost_alerts(id uuid,organization_id uuid,camera_id uuid,severity text,status text,alert_type text,observed_value numeric,threshold_value numeric,unit text);
create table public.storage_assets(organization_id uuid,expires_at timestamptz,deleted_at timestamptz);
create table public.trial_runs(id uuid,organization_id uuid,camera_id uuid,agent_id uuid,exploration_ends_at timestamptz,status text,purge_after timestamptz,purged_at timestamptz);
create table public.billing_invoices(id uuid,organization_id uuid,invoice_number text,due_at timestamptz,created_at timestamptz,total_cents int,status text);
create table public.billing_pix_payments(id uuid,organization_id uuid,invoice_id uuid,amount_cents int);
create table public.assistant_usage_events(organization_id uuid,status text,created_at timestamptz);
create table public.operational_alerts(id uuid default gen_random_uuid() primary key,organization_id uuid,site_id uuid,camera_id uuid,agent_id uuid,alert_code text,severity text,dedupe_key text,title text,summary text,condition jsonb,evidence jsonb,first_observed_at timestamptz,last_observed_at timestamptz,last_evaluated_at timestamptz,warning_generated_at timestamptz,occurrence_count int default 1,status text default 'open',resolved_at timestamptz,resolution_reason text);
create unique index operational_alerts_open_unique on public.operational_alerts(organization_id,dedupe_key) where status in ('open','acknowledged');
alter table public.operational_alerts enable row level security;
`;
const fixtureTime=new Date().toISOString();
const seed=`
insert into public.agents(id,organization_id,site_id,name,status,last_heartbeat_at,created_at,platform,version) values
 ('${a1}','${o1}','${s1}','synthetic A','online',now(),now()-interval '1 day','windows','1.0.9'),
 ('${a2}','${o2}','${s2}','synthetic B','online',now(),now()-interval '1 day','linux','1.0.9'),
 ('${a3}','${o1}','${s1}','synthetic C','online',now(),now()-interval '1 day','windows','1.0.9'),
 ('${a4}','${o2}','${s2}','synthetic D','disabled',now(),now()-interval '1 day','linux','1.0.9'),
 ('${a5}','${o2}','${s2}','synthetic E','online',now()-interval '2 hours',now()-interval '1 day','linux','1.0.8');
insert into public.cameras values
 ('${c1}','${o1}','${s1}','synthetic X','live_camera','active',now(),now()-interval '1 day'),
 ('${c2}','${o2}','${s2}','synthetic Y','live_camera','active',now(),now()-interval '1 day'),
 ('${c3}','${o2}','${s2}','synthetic Z','live_camera','active',now()-interval '1 hour',now()-interval '1 day');
insert into public.agent_health(organization_id,agent_id,queued_events,recorded_at) values
 ('${o1}','${a1}',700,now()-interval '10 minutes'),('${o1}','${a1}',100,now()-interval '2 minutes'),
 ('${o2}','${a2}',10,now()-interval '10 minutes'),('${o2}','${a2}',500,now()-interval '2 minutes'),
 ('${o2}','${a4}',null,now()-interval '1 minute'),('${o2}','${a5}',99,now()-interval '1 minute');
insert into public.analysis_jobs(organization_id,camera_id,status,created_at,last_error)
 select '${o1}','${c1}','failed',now()-interval '5 minutes',case when i=1 then null else 'synthetic_error' end from generate_series(1,3) i;
insert into public.analysis_jobs(organization_id,camera_id,status,created_at,last_error)
 select '${o2}','${c2}','failed',now()-interval '5 minutes','synthetic_error' from generate_series(1,10) i;
insert into public.analysis_jobs(organization_id,camera_id,status,created_at,last_error) values
 ('${o1}','${c1}','failed',now()-interval '31 minutes','old'),
 ('${o1}','${c1}','completed',now()-interval '1 minute','ignored'),
 ('${o2}','${c3}','failed',now()-interval '5 minutes','below_threshold'),
 ('${o2}','${c3}','failed',now()-interval '5 minutes','below_threshold');
-- Escopo de operação do mosaico, um alerta fiscal preservado, um alerta antigo resolvível.
insert into public.operational_alerts(organization_id,alert_code,severity,dedupe_key,last_evaluated_at,status) values
 ('${o1}','pdv_sync_delayed','warning','pdv:synthetic',now()-interval '5 minutes','open'),
 ('${o1}','agent_offline','warning','expired:synthetic',now()-interval '5 minutes','open'),
 ('${o2}','agent_offline','warning','vip_mosaic:synthetic',now()-interval '5 minutes','open');
insert into public.vip_mosaic_operation_requests values ('${a5}','${o2}');
insert into public.vip_mosaic_groups values ('${uuid(41)}','${o2}','${a5}',true);
insert into public.vip_mosaic_tiles values ('${c3}','${o2}','${uuid(41)}');
`.replaceAll('now()', "TIMESTAMPTZ '"+fixtureTime+"'");
const normalize = ({rows})=>rows.map(r=>{const {id,first_observed_at,last_observed_at,last_evaluated_at,warning_generated_at,resolved_at,...rest}=r;return {...rest,has_warning:warning_generated_at!==null,has_resolved:resolved_at!==null}});
const dump = async()=>normalize(await db.query("select * from operational_alerts order by organization_id,dedupe_key,status"));
const call=async()=>{
 const r=(await db.query("select public.refresh_operational_alerts_v1('1.0.9') result")).rows[0].result;
 delete r.evaluatedAt;return r;
};
const sample=async(implementation,mosaic=false,extra='')=>{
 await db.exec('begin');
 try {
   await db.exec(implementation);
   await db.exec(seed);
   if(extra) await db.exec(extra);
   await db.exec("select set_config('request.jwt.claim.role','service_role',true), set_config('test.mosaic','"+(mosaic?'on':'off')+"',true)");
   const results = [await call()]; const first=await dump();
   await db.exec("update operational_alerts set status='acknowledged' where alert_code='queue_accumulated' and organization_id='"+o1+"'");
   results.push(await call()); const repeat=await dump();
   // Clear alert-driving data; preserve unrelated alerts and verify moved-to-resolved states.
   await db.exec("update agent_health set queued_events=0; update analysis_jobs set status='completed' where status='failed';");
   results.push(await call()); const last=await dump();
   return {results,first,repeat,last};
 } finally { await db.exec('rollback');}
};
try {
 await db.exec(sql);
 await db.exec("CREATE OR REPLACE FUNCTION private.upsert_operational_alert_v1(p_organization_id uuid, p_site_id uuid, p_camera_id uuid, p_agent_id uuid, p_alert_code text, p_severity text, p_dedupe_key text, p_title text, p_summary text, p_condition jsonb, p_evidence jsonb, p_evaluated_at timestamp with time zone)\n RETURNS uuid\n LANGUAGE plpgsql\n SECURITY DEFINER\n SET search_path TO 'public', 'private', 'pg_temp'\nAS $function$\ndeclare\n  v_id uuid;\nbegin\n  insert into public.operational_alerts (\n    organization_id, site_id, camera_id, agent_id, alert_code, severity,\n    dedupe_key, title, summary, condition, evidence, first_observed_at,\n    last_observed_at, last_evaluated_at, warning_generated_at\n  ) values (\n    p_organization_id, p_site_id, p_camera_id, p_agent_id, p_alert_code,\n    p_severity, p_dedupe_key, p_title, p_summary,\n    coalesce(p_condition, '{}'::jsonb), coalesce(p_evidence, '{}'::jsonb),\n    p_evaluated_at, p_evaluated_at, p_evaluated_at,\n    case when p_severity = 'critical' then p_evaluated_at end\n  )\n  on conflict (organization_id, dedupe_key)\n    where status in ('open', 'acknowledged')\n  do update set\n    site_id = excluded.site_id,\n    camera_id = excluded.camera_id,\n    agent_id = excluded.agent_id,\n    severity = excluded.severity,\n    title = excluded.title,\n    summary = excluded.summary,\n    condition = excluded.condition,\n    evidence = excluded.evidence,\n    last_observed_at = excluded.last_observed_at,\n    last_evaluated_at = excluded.last_evaluated_at,\n    occurrence_count = public.operational_alerts.occurrence_count + 1,\n    warning_generated_at = case\n      when excluded.severity = 'critical'\n        then coalesce(public.operational_alerts.warning_generated_at, excluded.last_observed_at)\n      else public.operational_alerts.warning_generated_at\n    end\n  returning id into v_id;\n  return v_id;\nend;\n$function$\n\n");
 await db.exec(original);
 await db.exec("revoke all on function public.refresh_operational_alerts_v1(text) from public,anon,authenticated; grant execute on function public.refresh_operational_alerts_v1(text) to service_role;");
 const before=(await db.query("select proacl::text acl, prosecdef, proconfig, proowner from pg_proc where oid='public.refresh_operational_alerts_v1(text)'::regprocedure")).rows[0];
 await db.exec('begin');
 await db.exec(migration);
 await db.exec('commit');
 await db.exec('begin');
 await assert.rejects(db.exec(migration),e=>/baseline drift/.test(e.message));
 await db.exec('rollback');
 pass('guard impede migração sobre função divergente');
 const after=(await db.query("select proacl::text acl, prosecdef, proconfig, proowner from pg_proc where oid='public.refresh_operational_alerts_v1(text)'::regprocedure")).rows[0];
 assert.deepEqual(after,before);pass('ACL, owner, SECURITY DEFINER e search_path preservados');
 for(const role of ['anon','authenticated']) {
   await db.exec('set role '+role);
   try {await assert.rejects(db.query("select public.refresh_operational_alerts_v1('1.0.9')"),e=>e.code==='42501');}
   finally {await db.exec('reset role')}
 }
 pass('anon e authenticated recusados');
 await db.exec("select set_config('request.jwt.claim.role','authenticated',false);");
 await assert.rejects(db.query("select public.refresh_operational_alerts_v1('1.0.9')"),e=>e.code==='42501');
 pass('guarda interna exige service_role');
 for(const mosaic of [false,true]){
   const expected=await sample(original,mosaic);
   const actual=await sample(candidate,mosaic);
   assert.deepEqual(actual,expected);
   const queue = actual.first.filter(r=>r.alert_code==='queue_accumulated');
   assert.deepEqual(queue.map(x=>[x.organization_id,x.severity,x.condition.queuedEvents]),[[o1,'warning',100],[o2,'critical',500]]);
   const fail=actual.first.filter(x=>x.alert_code==='analysis_failing');
   assert.deepEqual(fail.map(x=>[x.organization_id,x.severity,x.condition.failures]),[[o1,'warning',3],[o2,'critical',10]]);
   assert.ok(actual.repeat.find(x=>x.alert_code==='queue_accumulated'&&x.organization_id===o1).status==='acknowledged');
   assert.ok(actual.last.filter(r=>r.alert_code==='queue_accumulated'||r.alert_code==='analysis_failing').every(r=>r.status==='resolved'));
   assert.equal(actual.last.find(x=>x.alert_code==='pdv_sync_delayed').status,'open');
   assert.equal(actual.last.find(x=>x.dedupe_key==='vip_mosaic:synthetic').status,mosaic?'open':'resolved');
   pass('RPC integral, dois tenants, limiares, amostra mais recente, estado/ACK/resolução; mosaico '+mosaic);
 }
 // Ties with equivalent queue values are semantically identical under either selection.
 const ties="insert into agent_health(organization_id,agent_id,queued_events,recorded_at) select organization_id,agent_id,queued_events,recorded_at from agent_health where agent_id='"+a1+"' and queued_events=100;";
 assert.deepEqual(await sample(original,false,ties),await sample(candidate,false,ties));
 pass('último timestamp empatado (amostras equivalentes)');
 // Empty data: no alerts and no accidental new side effects.
 await db.exec("select set_config('request.jwt.claim.role','service_role',false), set_config('test.mosaic','off',false);");
 assert.deepEqual(await call(),{active:0,opened:0,resolved:0});
 pass('base vazia sem alertas');
 await db.exec('set role service_role');
 try {assert.deepEqual(await call(),{active:0,opened:0,resolved:0});}
 finally {await db.exec('reset role');}
 pass('chamada executada efetivamente como service_role');
 await db.exec('begin');
 await db.exec(rollback);
 await db.exec('commit');
 assert.deepEqual((await db.query("select proacl::text acl, prosecdef, proconfig, proowner from pg_proc where oid='public.refresh_operational_alerts_v1(text)'::regprocedure")).rows[0],before);
 pass('rollback restaura função e mantém ACL');
 console.log('TOTAL',tests,'APROVADOS');
} finally {await db.close()}
