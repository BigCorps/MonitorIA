import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
const read=(file:string)=>readFileSync(`supabase/migrations/${file}.sql`,'utf8');
test('VIP live ingestion agrees with grants and preserves legacy authorization paths',async()=>{
 const db=new PGlite();
 try{
 await db.exec(`create schema private;
 create table public.camera_subscriptions(camera_id uuid,status text,current_period_end timestamptz,grace_ends_at timestamptz,plan_code text);
 create table public.trial_runs(id uuid,organization_id uuid,camera_id uuid,capture_started_at timestamptz,capture_ends_at timestamptz,status text,selected_plan_code text,created_at timestamptz);
 create table public.trial_run_cameras(trial_run_id uuid,camera_id uuid,organization_id uuid,status text,selected_plan_code text);
 create table public.recording_sessions(id uuid,organization_id uuid,camera_id uuid,status text,plan_code text,trial_run_id uuid);
 create table public.billing_accounts(organization_id uuid,entitlement_enforcement_enabled boolean);
 create table public.vip_projects(id uuid,organization_id uuid,status text);
 create table public.vip_project_cameras(project_id uuid,organization_id uuid,camera_id uuid,status text);
 create table public.vip_contracts(id uuid,project_id uuid,organization_id uuid,status text,base_period_start timestamptz,base_period_end timestamptz,metadata jsonb,activated_at timestamptz,created_at timestamptz);
 create table public.analysis_jobs(organization_id uuid,camera_id uuid,source_agent_id uuid,agent_event_id uuid,recording_session_id uuid,started_at timestamptz,analysis_plan_code text,trial_run_id uuid);
 `);
 const foundation=read('20261002003111_monitoria_vip_gate5_entitlement_foundation');
 await db.exec(foundation.slice(foundation.indexOf('create or replace function private.vip_contract_is_current'),foundation.indexOf('revoke all on function private.vip_contract_is_current')));
 const baseline=read('20260920234205_recordings_v1');
 await db.exec(baseline.slice(baseline.indexOf('create or replace function private.enforce_monitoria_analysis_entitlement()'),baseline.indexOf('revoke all on function private.enforce_monitoria_analysis_entitlement()')));
 await db.exec(`create trigger entitlement before insert on analysis_jobs for each row execute function private.enforce_monitoria_analysis_entitlement();
 insert into vip_projects values ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','active');
 insert into vip_project_cameras values ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','active');
 insert into vip_contracts values (gen_random_uuid(),'00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','active',now()-interval '1 day',now()+interval '29 days','{}',now(),now());`);
 const insert=(start="now()",org="00000000-0000-4000-8000-000000000001")=>db.query<{analysis_plan_code:string}>(`insert into analysis_jobs(organization_id,camera_id,source_agent_id,agent_event_id,started_at) values ('${org}','00000000-0000-4000-8000-000000000002',gen_random_uuid(),gen_random_uuid(),${start}) returning analysis_plan_code`);
 await assert.rejects(insert(),/camera_monitoring_not_allowed/);
 await db.exec(read('20261019121733_vip_live_analysis_entitlement'));
 assert.equal((await insert()).rows[0].analysis_plan_code,'intensive');
 await assert.rejects(insert("now()-interval '2 days'"),/camera_monitoring_not_allowed/);
 await assert.rejects(insert('now()', '00000000-0000-4000-8000-000000000009'),/camera_monitoring_not_allowed/);
 await db.exec(`update vip_contracts set status='grace_period',metadata=jsonb_build_object('graceEndsAt',now()+interval '2 days');`);
 assert.equal((await insert()).rows[0].analysis_plan_code,'intensive');
 for(const change of ["update vip_contracts set metadata=jsonb_build_object('graceEndsAt',now()-interval '1 second')", "update vip_contracts set status='awaiting_payment'", "update vip_contracts set status='active',base_period_start=now()+interval '1 day'", "update vip_contracts set base_period_start=now()-interval '1 day'; update vip_projects set status='payment_pending'", "update vip_projects set status='active'; update vip_project_cameras set status='removed'"]){
 await db.exec(change); await assert.rejects(insert(),/camera_monitoring_not_allowed/);
 }
 await db.exec(`insert into camera_subscriptions values ('00000000-0000-4000-8000-000000000002','active',now()+interval '1 day',null,'standard')`);
 assert.equal((await insert()).rows[0].analysis_plan_code,'standard');
 await db.exec(`update camera_subscriptions set status='grace_period',grace_ends_at=now()+interval '1 day'`);
 assert.equal((await insert()).rows[0].analysis_plan_code,'standard');
 await db.exec(`delete from camera_subscriptions; insert into trial_runs values(gen_random_uuid(),'00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',now()-interval '1 hour',now()+interval '1 hour','running','basic',now())`);
 assert.equal((await insert()).rows[0].analysis_plan_code,'basic');
 await db.exec(`insert into recording_sessions values('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','processing','standard',null)`);
 const recording=await db.query<{analysis_plan_code:string}>(`insert into analysis_jobs(organization_id,camera_id,source_agent_id,recording_session_id,started_at) values('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',gen_random_uuid(),'00000000-0000-4000-8000-000000000004',now()) returning analysis_plan_code`);
 assert.equal(recording.rows[0].analysis_plan_code,'standard');
 await assert.rejects(db.exec(read('20261019121733_vip_live_analysis_entitlement')),/already_present/);
 }finally{await db.close();}
});
