import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import {readFile} from "node:fs/promises";
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const org=id(1),camera=id(2),agent=id(3),site=id(4),session=id(5);
const sql=(await Promise.all(["20261218220544_phase2c_direct_event_upload_staging.sql","20261218220700_phase2c_direct_event_upload_safe_abort.sql","20261220202153_phase2c_direct_event_production_scopes.sql"].map(name=>readFile(new URL("../supabase/migrations/"+name,import.meta.url),"utf8")))).join("\n");
test("5D.2 direct scope: explicit Windows permission, current Agent, rollback, same installation",async()=>{
 const db=new PGlite();
 try{
 await db.exec(`
 create role anon; create role authenticated; create role service_role bypassrls; create role supabase_storage_admin;
 create schema storage;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text);
 alter table storage.objects enable row level security;
 create policy mock_broad on storage.objects to public using(true) with check(true);
 create table agents(id uuid primary key,organization_id uuid,site_id uuid,platform text,status text);
 create table cameras(id uuid primary key,organization_id uuid,site_id uuid,status text);
 create table agent_cameras(agent_id uuid,camera_id uuid,enabled boolean);
 create table camera_entitlements(camera_id uuid,organization_id uuid,monitoring_allowed boolean);
 create table capture_sessions(id uuid,organization_id uuid,camera_id uuid,agent_id uuid);
 create table analysis_jobs(id uuid primary key,organization_id uuid,camera_id uuid,source_agent_id uuid,agent_event_id uuid,status text,unique(camera_id,agent_event_id));
 create table event_ingestions(id uuid primary key,analysis_job_id uuid references analysis_jobs(id) on delete cascade,organization_id uuid,camera_id uuid,source_agent_id uuid,agent_event_id uuid,status text,evidence_ready_at timestamptz);
 create table events(id uuid primary key,analysis_job_id uuid references analysis_jobs(id));
 create table storage_assets(id uuid primary key,analysis_job_id uuid references analysis_jobs(id),organization_id uuid,camera_id uuid,event_id uuid,bucket text);
 grant usage on schema public,storage to service_role,anon,authenticated;
 grant all on all tables in schema public to service_role;
 grant select,insert on storage.objects to anon,authenticated;
 insert into agents values('${agent}','${org}','${site}','linux','online');
 insert into cameras values('${camera}','${org}','${site}','online');
 insert into agent_cameras values('${agent}','${camera}',true);
 insert into camera_entitlements values('${camera}','${org}',true);
 insert into capture_sessions values('${session}','${org}','${camera}','${agent}');
 `);
 await db.exec(sql);

 await db.exec("alter table agents add column version text;update agents set platform='win32', version='1.0.9'");
 await db.exec(await readFile(new URL("../supabase/changes/phase5d2_windows_direct_candidate.sql",import.meta.url),"utf8"));
 await db.exec("set role authenticated");
 await assert.rejects(db.query("select public.event_direct_upload_scope_v1($1,$2,$3)",[org,camera,agent]));
 await db.exec("reset role;set role service_role");
 await db.exec("update event_direct_upload_storage_probe set verified_at=now() where id=true");
 const manifest=(event:string,ss:string|null=session,frames=1)=>({eventId:event,sessionId:ss,frames:Array.from({length:frames},()=>({label:"start"}))});
 const prod=(o=org,c=camera,a=agent)=>db.query<{ok:boolean}>("select public.event_direct_upload_production_scope_v1($1,$2,$3) ok",[o,c,a]).then(r=>r.rows[0]!.ok);
 const prodReserve=(ev=id(80),o=org,c=camera,a=agent)=>db.query<{g:{id:string}|null}>("select public.reserve_event_direct_production_grant_v1($1,$2,$3,$4,$5::jsonb) g",[o,c,a,ev,JSON.stringify(manifest(ev))]).then(r=>r.rows[0]!.g);
 const prodClaim=(gid:string,o=org,c=camera,a=agent)=>db.query<{g:unknown}>("select public.claim_event_direct_production_grant_v1($1,$2,$3,$4) g",[gid,o,c,a]).then(r=>r.rows[0]!.g);
 assert.equal(await prod(),false);assert.equal(await prodReserve(),null);
 await db.query("insert into event_direct_upload_production_scopes(organization_id,camera_id,agent_id,authorization_reason) values($1,$2,$3,'fixture only')",[org,camera,agent]);
 assert.equal(await prod(),false);
 await db.exec("update event_direct_upload_production_scopes set enabled=true");

 assert.equal(await prod(),false);
 await db.exec("update agents set version='1.1.0'");
 assert.equal(await prodReserve(),null);
 await db.exec("update event_direct_upload_production_scopes set windows_approved=true");
 assert.equal(await prod(),true);
 assert.equal(await prodReserve(id(92),org,camera,id(91)),null);
 const reserved=await prodReserve(); assert.ok(reserved);
 await db.exec("update event_direct_upload_production_scopes set windows_approved=false");
 assert.equal(await prodClaim(reserved.id),null);
 await db.exec("update event_direct_upload_production_scopes set windows_approved=true");
 assert.ok(await prodClaim(reserved.id));
 await db.exec("update agents set version='1.0.9'");
 assert.equal(await prod(),false);
 await db.exec("update agents set platform='linux';update event_direct_upload_production_scopes set windows_approved=false");
 assert.equal(await prod(),true);
 }finally{await db.close();}
});
