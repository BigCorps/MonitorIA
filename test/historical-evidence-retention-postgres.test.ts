import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
const migration=readFileSync(new URL("../supabase/migrations/20261221163042_historical_evidence_exploration.sql",import.meta.url),"utf8");
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
test("seven-day evidence floor is separate from capture, scoped, preserves longer retention and is idempotent",async()=>{
 const db=new PGlite();
 try{
 await db.exec(`
 create role anon;create role authenticated;create role service_role;
 create schema auth;create schema private;create schema storage;
 create function auth.role() returns text language sql stable as $$select current_setting('request.jwt.claim.role',true)$$;
 create table cameras(id uuid primary key,organization_id uuid);
 create table billing_accounts(organization_id uuid,status text);
 create table camera_subscriptions(camera_id uuid,organization_id uuid,status text,activated_at timestamptz,cancelled_at timestamptz,suspended_at timestamptz,current_period_start timestamptz,current_period_end timestamptz,grace_ends_at timestamptz,plan_code text);
 create table trial_runs(id uuid,organization_id uuid,camera_id uuid,status text,capture_started_at timestamptz,capture_ends_at timestamptz,exploration_ends_at timestamptz,purge_after timestamptz,selected_plan_code text);
 create table trial_run_cameras(id uuid,trial_run_id uuid,camera_id uuid,organization_id uuid,status text,capture_started_at timestamptz,capture_ends_at timestamptz,selected_plan_code text);
 create table vip_project_cameras(project_id uuid,organization_id uuid,camera_id uuid,status text);
 create table vip_projects(id uuid,organization_id uuid,status text);
 create table vip_contracts(project_id uuid,organization_id uuid,status text,metadata jsonb,activated_at timestamptz,paid_at timestamptz,cancelled_at timestamptz,base_period_start timestamptz,base_period_end timestamptz);
 create table storage.objects(bucket_id text,name text);
 create table storage_assets(id uuid,organization_id uuid,camera_id uuid,status text,kind text,bucket text,storage_path text,created_at timestamptz,captured_at timestamptz,expires_at timestamptz,deleted_at timestamptz,trial_run_id uuid,analysis_job_id uuid,event_id uuid,retention_class text);
 create table events(id uuid,organization_id uuid,camera_id uuid,trial_run_id uuid,started_at timestamptz,expires_at timestamptz,deleted_at timestamptz);
 create table pdv_sale_clips(id uuid,organization_id uuid,camera_id uuid,status text,ready_at timestamptz,requested_start_at timestamptz,requested_end_at timestamptz,expires_at timestamptz);
 create function private.reclassify_monitoria_job_assets(uuid) returns jsonb language sql as $$select '{}'::jsonb$$;
 insert into cameras values ('${id(1)}','${id(100)}'),('${id(2)}','${id(100)}'),('${id(3)}','${id(101)}'),('${id(4)}','${id(101)}');
 insert into billing_accounts values ('${id(100)}','active'),('${id(101)}','active');
 insert into camera_subscriptions values
 ('${id(1)}','${id(100)}','suspended',now()-interval '4 days',null,now()-interval '23 hours',now()-interval '4 days',now()-interval '1 day',now()-interval '1 day','intensive'),
 ('${id(2)}','${id(100)}','active',now()-interval '4 days',null,null,now()-interval '4 days',now()+interval '20 days',null,'intensive'),
 ('${id(3)}','${id(101)}','suspended',now()-interval '4 days',null,now()-interval '3 days',now()-interval '4 days',now()-interval '1 day',now()-interval '1 day','intensive');
 insert into trial_runs values ('${id(40)}','${id(101)}','${id(4)}','exploration',now()-interval '2 days',now()-interval '1 day',now()+interval '6 days',now()+interval '13 days','basic');
 insert into storage_assets values
 ('${id(10)}','${id(100)}','${id(1)}','ready','analysis_frame','analysis-frames','ok',now()-interval '2 days',now()-interval '2 days',now()+interval '1 day',null,null,'${id(99)}',null,'temporary'),
 ('${id(11)}','${id(100)}','${id(1)}','ready','analysis_frame','analysis-frames','expired',now()-interval '2 days',now()-interval '2 days',now()-interval '12 hours',null,null,null,null,'temporary'),
 ('${id(12)}','${id(100)}','${id(1)}','ready','analysis_frame','analysis-frames','alreadygone',now()-interval '2 days',now()-interval '2 days',now()-interval '12 hours',null,null,null,null,'temporary'),
 ('${id(13)}','${id(100)}','${id(1)}','ready','preserved_clip','preserved-clips','long',now()-interval '2 days',now()-interval '2 days',now()+interval '30 days',null,null,null,null,'clip'),
 ('${id(14)}','${id(100)}','${id(2)}','ready','analysis_frame','analysis-frames','active',now()-interval '2 days',now()-interval '2 days',now()+interval '1 day',null,null,null,null,'temporary'),
 ('${id(15)}','${id(101)}','${id(3)}','ready','analysis_frame','analysis-frames','revoked',now()-interval '2 days',now()-interval '2 days',now()+interval '1 day',null,null,null,null,'temporary'),
 ('${id(16)}','${id(101)}','${id(4)}','ready','analysis_frame','analysis-frames','trial',now()-interval '36 hours',now()-interval '36 hours',now()+interval '1 day',null,'${id(40)}',null,null,'temporary'),
 ('${id(17)}','${id(101)}','${id(3)}','ready','analysis_frame','analysis-frames','wrongtrial',now()-interval '36 hours',now()-interval '36 hours',now()+interval '1 day',null,'${id(40)}',null,null,'temporary');
 insert into storage.objects values ('analysis-frames','expired');
 insert into pdv_sale_clips values
 ('${id(20)}','${id(100)}','${id(1)}','ready',now()-interval '2 days',now()-interval '2 days 1 minute',now()-interval '2 days',now()+interval '1 day'),
 ('${id(21)}','${id(100)}','${id(1)}','pending',null,now()-interval '2 days 1 minute',now()-interval '2 days',now()+interval '1 day');
 `);
 await db.exec(migration);
 await db.exec(readFileSync(new URL("../supabase/migrations/20270102001305_retention_floor_window_batches.sql",import.meta.url),"utf8"));
 await db.exec("create trigger trg_storage_assets_retention_reclassify after update on storage_assets referencing old table as old_rows new table as new_rows for each statement execute function private.reclassify_monitoria_assets_after_update();");
 await db.exec("set request.jwt.claim.role='service_role'");
 const rows=async(q:string)=>(await db.query<Record<string,unknown>>(q)).rows;
 assert.equal((await rows(`select count(*)::int n from public.monitoria_historical_evidence_window_v1('${id(100)}','${id(1)}')`))[0].n,1);
 for(const [org,cam] of [[100,2],[100,3],[101,3]])assert.equal((await rows(`select count(*)::int n from public.monitoria_historical_evidence_window_v1('${id(org)}','${id(cam)}')`))[0].n,0);
 const first=(await rows("select public.monitoria_refresh_evidence_floors_v1() result"))[0].result;
 assert.deepEqual(first,{assets:3,clips:1,events:0,backlog:false});
 assert.deepEqual((await rows("select public.monitoria_refresh_evidence_floors_v1() result"))[0].result,{assets:0,clips:0,events:0,backlog:false});
 const kept=await rows("select id from storage_assets where expires_at>now()+interval '5 days' order by id");
 assert.deepEqual(kept.map(r=>r.id),[id(10),id(11),id(13),id(16)]);
 assert.deepEqual((await rows("select id from pdv_sale_clips where expires_at>now()+interval '5 days'")).map(r=>r.id),[id(20)]);
 // Seed while the subscription is still active, then close the capture
 // window. The short-lived frames now need protection in multiple passes.
 await db.exec(`
 insert into events values ('${id(999)}','${id(100)}','${id(2)}',null,now()-interval '2 days',now()+interval '1 day',null);
 insert into storage_assets(id,organization_id,camera_id,status,kind,bucket,storage_path,created_at,captured_at,expires_at,event_id,retention_class)
 select gen_random_uuid(),'${id(100)}','${id(2)}','ready','analysis_frame','analysis-frames','batch-'||g,
    now()-interval '2 days',now()-interval '2 days',now()+case when g=1 then interval '2 hours' else interval '1 day' end,'${id(999)}','temporary'
 from generate_series(1,257) g;
 update camera_subscriptions set status='suspended',suspended_at=now()-interval '23 hours',
    current_period_end=now()-interval '1 day',grace_ends_at=now()-interval '1 day'
 where camera_id='${id(2)}';
 `);
 const pass=async()=>(await rows("select public.monitoria_refresh_evidence_floors_v1() result"))[0].result;
 // The existing frame for camera 2 is also eligible.
 // A skipped candidate simulates an expiry that changed after selection.
 // Counting only the successful updates would wrongly report completion.
 await db.exec(`
 create function skip_candidate() returns trigger language plpgsql as $$begin return null; end;$$;
 create trigger hold_one before update on storage_assets for each row
 when (old.storage_path='batch-1') execute function skip_candidate();
 `);
 assert.deepEqual(await pass(),{assets:127,clips:0,events:1,backlog:true});
 await db.exec("drop trigger hold_one on storage_assets");
 assert.deepEqual(await pass(),{assets:128,clips:0,events:0,backlog:true});
 assert.deepEqual(await pass(),{assets:3,clips:0,events:0,backlog:false});
 assert.deepEqual(await pass(),{assets:0,clips:0,events:0,backlog:false});
 assert.equal((await rows("select count(*)::int n from storage_assets where storage_path like 'batch-%' and expires_at>now()+interval '5 days'"))[0].n,257);
 assert.equal((await rows("select count(*)::int n from storage_assets where storage_path='alreadygone' and expires_at<now()"))[0].n,1);
 await db.exec("set request.jwt.claim.role='authenticated'");
 assert.equal((await rows(`select count(*)::int n from public.monitoria_historical_evidence_window_v1('${id(100)}','${id(1)}')`))[0].n,0);
 await assert.rejects(db.query("select public.monitoria_refresh_evidence_floors_v1()"),/service_role_required/);
 }finally{await db.close();}
});
