import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const file = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const migration = file('../../supabase/migrations/20261218170235_avoid_redundant_ai_health_rollup_writes.sql');
const rollback = file('../../supabase/rollback/rollback_20261218170235_avoid_redundant_ai_health_rollup_writes.sql');
const names = [
  'refresh_monitoria_ai_usage_daily(date,date)',
  'refresh_monitoria_ai_usage_monthly(date,date)',
  'rollup_monitoria_agent_health_v2(timestamp with time zone)',
  'rollup_monitoria_processing_v2(timestamp with time zone)'
];
const originalFunctions = rollback.match(/CREATE OR REPLACE FUNCTION[\s\S]*?\$function\$;/g);
assert.equal(originalFunctions.length, names.length);
const defs = originalFunctions.map((def, i) => ({name: names[i],def}));
const db = new PGlite();
const org = ['00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002'];
const camera = ['00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000012','00000000-0000-0000-0000-000000000013','00000000-0000-0000-0000-000000000014'];
const job = ['00000000-0000-0000-0000-000000000021','00000000-0000-0000-0000-000000000022'];
const q = (v)=>"'"+v+"'";
const o=org.map(q), c=camera.map(q), j=job.map(q);
await db.exec(file('ai-health-rollup-schema.sql'));
await db.exec(`begin; set local timezone='UTC'; set local test.service_role='yes';
insert into cameras values (${c[0]},${o[0]},'balanced'),(${c[1]},${o[1]},'detailed'),(${c[2]},${o[1]},'balanced'),(${c[3]},${o[0]},null);
insert into ai_cost_settings (id,usd_to_brl,projection_min_jobs,projection_min_hours) values (1,5.5,1,1);
insert into analysis_jobs (id,organization_id,camera_id,status,started_at,ended_at,analysis_plan_code,model_chain) values
(${j[0]},${o[0]},${c[0]},'completed',current_date+interval '1h',current_date+interval '4h','balanced','[{"role":"escalation"}]'),
(${j[1]},${o[1]},${c[1]},'failed',current_date+interval '2h',null,'detailed','[]');
insert into events (id,analysis_job_id,requires_review,confidence) values (${j[0]},${j[0]},true,0.8),(${j[1]},${j[1]},false,0.7);
insert into usage_events (id,organization_id,camera_id,model,metadata,input_tokens,output_tokens,cached_input_tokens,reasoning_tokens,estimated_cost_usd,created_at,analysis_plan_code) values
(1,${o[0]},${c[0]},'nano','{"role":"primary","latency_ms":"200"}',100,50,20,0,0.01,current_date+interval '2h','balanced'),
(2,${o[0]},${c[0]},'mini','{"role":"verifier","latency_ms":"300"}',500,100,50,10,0.02,current_date+interval '3h','balanced'),
(3,${o[1]},${c[2]},'nano','{"role":"ab_candidate","latency_ms":"invalid"}',100,0,0,0,0.005,current_date+interval '1h',null),
(4,${o[0]},null,'mini','{}',500,100,0,0,0.03,current_date,null);
insert into camera_usage_daily(camera_id,organization_id,usage_date,events_count,storage_bytes_added,keyframes_added,clips_added,updated_at) values
(${c[0]},${o[0]},current_date,99,456,7,8,now()-interval '1h'),
(${c[3]},${o[0]},current_date,99,123,1,2,now()-interval '1h'),
(${c[3]},${o[0]},current_date-100,99,999,1,2,now()-interval '1h');
insert into camera_usage_monthly (camera_id,organization_id,usage_month,events_count,storage_bytes_added) values
(${c[0]},${o[0]},date_trunc('month',current_date),55,777),
(${c[3]},${o[0]},date_trunc('month',current_date),55,888),
(${c[2]},${o[1]},date_trunc('month',current_date)-interval '1 month',55,999);
insert into agent_health(id,organization_id,agent_id,recorded_at,status,cpu_percent,memory_bytes,disk_free_bytes,queued_events,metadata) values
(1,${o[0]},${c[0]},date_trunc('hour',now())-interval '80 minutes','online',10,100,500,1,'{"eventsSentDelta":1,"queueAgeSeconds":4}'),
(2,${o[0]},${c[0]},date_trunc('hour',now())-interval '75 minutes','degraded',20,200,400,3,'{"eventsSentDelta":2,"queueAgeSeconds":7}'),
(3,${o[1]},${c[1]},date_trunc('hour',now())-interval '3 hours','online',null,null,null,null,'{}'),
(4,${o[1]},${c[1]},date_trunc('hour',now())-interval '49 hours','online',10,100,500,1,'{}'),
(5,${o[0]},${c[0]},date_trunc('hour',now())+interval '1 minute','online',10,100,500,1,'{}');
insert into event_ingestions (id,organization_id,created_at,completed_at,status,attempt_count) values
(${j[0]},${o[0]},date_trunc('hour',now())-interval '80 minutes',null,'retry',2),
(${j[1]},${o[1]},date_trunc('hour',now())-interval '3 hours',null,'failed_terminal',3);

`);
for(const d of defs){
 await db.exec(d.def);
 await db.exec('revoke all on function public.'+d.name+' from public, anon, authenticated; grant execute on function public.'+d.name+' to service_role');
}
const privileges = async()=> (await db.query("select oid::regprocedure::text as name, proacl::text as acl, prosecdef, proconfig from pg_proc where proname in ('refresh_monitoria_ai_usage_daily','refresh_monitoria_ai_usage_monthly','rollup_monitoria_agent_health_v2','rollup_monitoria_processing_v2') order by proname")).rows;
const beforePrivileges = await privileges();
await db.exec('savepoint fixture');
const calls = [
  "select refresh_monitoria_ai_usage_daily(current_date-10,current_date) as n",
  "select refresh_monitoria_ai_usage_monthly(current_date,current_date) as n",
  "select rollup_monitoria_agent_health_v2(date_trunc('hour',now())) as n",
  "select rollup_monitoria_processing_v2(date_trunc('hour',now())) as n"
];
const tables=['camera_usage_daily','camera_usage_monthly','agent_health_hourly','monitoria_processing_hourly','agent_health'];
async function snapshot(){
  return Promise.all(tables.map(async t=>(await db.query('select to_jsonb(t) as row from public.'+t+' t order by to_jsonb(t)::text')).rows));
}
async function batch(){
 await db.exec('delete from test_writes');
 const returned=[];
 for(const sql of calls) returned.push((await db.query(sql)).rows);
 const rows=await snapshot();
 const writes=(await db.query("select table_name,count(*)::int as n from test_writes group by table_name order by table_name")).rows;
 return {returned,rows,writes};
}
async function scenario(which){
 if(which==='candidate') await db.exec(migration);
 const initial=await batch(), repeat=await batch();
 await db.exec(`update event_ingestions set status='completed', completed_at=created_at+interval '1 minute' where id=${j[0]};
 update agent_health set cpu_percent=25,metadata='{"eventsSentDelta":8}' where id=1;
 update events set deleted_at=now() where id=${j[1]};
 delete from usage_events where id=3;
 insert into usage_events (id,organization_id,camera_id,model,metadata,input_tokens,output_tokens,cached_input_tokens,reasoning_tokens,estimated_cost_usd,created_at,analysis_plan_code)
 values (9,${o[1]},${c[1]},'mini','{"role":"verifier","latency_ms":"800"}',100,0,0,0,0.003,current_date-1,'detailed');`);
 const corrected=await batch();
 await db.exec('delete from analysis_jobs; delete from usage_events; delete from agent_health; delete from event_ingestions;');
 const empty=await batch();
 return [initial,repeat,corrected,empty];
}
const baseline=await scenario('def');
await db.exec('rollback to fixture');
const candidate=await scenario('candidate');
for(let i=0;i<baseline.length;i++){
 assert.deepEqual(candidate[i].returned,baseline[i].returned,'returned count '+i);
 assert.deepEqual(candidate[i].rows,baseline[i].rows,'data parity '+i);
 console.log('scenario',i,'legacy writes',JSON.stringify(baseline[i].writes),'candidate writes',JSON.stringify(candidate[i].writes));
}
assert.equal(candidate[1].writes.find(x=>x.table_name==='agent_health_hourly'),undefined);
assert.equal(candidate[1].writes.find(x=>x.table_name==='monitoria_processing_hourly'),undefined);
assert.ok(candidate[1].writes.find(x=>x.table_name==='camera_usage_daily').n<baseline[1].writes.find(x=>x.table_name==='camera_usage_daily').n);
assert.ok(candidate[1].writes.find(x=>x.table_name==='camera_usage_monthly').n<baseline[1].writes.find(x=>x.table_name==='camera_usage_monthly').n);
assert.deepEqual(await privileges(), beforePrivileges);
await db.exec('savepoint guard_check');
await assert.rejects(db.exec(migration),/rollup_function_drift/);
await db.exec('rollback to guard_check');
await db.exec(rollback);
assert.deepEqual(await privileges(), beforePrivileges);
await db.exec(migration);
await db.exec('set local test.service_role=\'no\'; savepoint unauthorized');
for(const sql of calls){
 await assert.rejects(db.query(sql),/forbidden/);
 await db.exec('rollback to unauthorized');
}
await db.exec("set local test.service_role='yes'; savepoint invalid");
await assert.rejects(db.query("select refresh_monitoria_ai_usage_daily(current_date,current_date-1)"),/invalid_usage_window/);
await db.exec('rollback to invalid');
await assert.rejects(db.query("select refresh_monitoria_ai_usage_monthly(current_date,current_date-45)"),/invalid_month_window/);
await db.exec('rollback to invalid');
await db.exec('rollback');
console.log('ROLLUP_PARITY_OK: 4 scenarios, 16 return/state comparisons, skipped unchanged writes, service guard, range guards, exact migration and rollback, ACL');
await db.close();
