import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
test("legacy multipart database contract: scoped claim, persisted resolution, no duplicate paid permit, existing single clip",async()=>{
 const db=new PGlite();
 const org="10000000-0000-4000-8000-000000000001",module="10000000-0000-4000-8000-000000000002",camera="10000000-0000-4000-8000-000000000003",agent="10000000-0000-4000-8000-000000000004",zone="10000000-0000-4000-8000-000000000005";
 const from="2020-01-01T00:00:00Z";
 try{
 await db.exec(`
 create role anon; create role authenticated; create role service_role bypassrls;
 create table public.agent_pdv_modules(id uuid,organization_id uuid,agent_id uuid,branch_code text,provider text,enabled boolean,paused boolean,activated_at timestamptz,sales_visible_from timestamptz);
 create table public.agent_pdv_receipts(module_id uuid,terminal_id text,sale_id text,revision bigint,receipt jsonb,sale_received_at timestamptz);
 create table public.agent_pdv_terminals(module_id uuid,terminal_id text,camera_id uuid,zone_id uuid);
 create table public.billing_accounts(organization_id uuid,metadata jsonb);
 create table public.pdv_temporal_gates(organization_id uuid,enabled boolean);
 create table public.pdv_sale_clips(id uuid,organization_id uuid,local_module_id uuid,agent_id uuid,camera_id uuid,zone_id uuid,analysis_zone_id uuid,branch_code text,terminal_id text,sale_id text,part_index int,part_count int,status text,expires_at timestamptz,content_sha256 text,byte_size int,actual_duration_seconds numeric,requested_start_at timestamptz,requested_end_at timestamptz,analysis_state text,visual_submitted boolean,analysis_probable_items int,analysis_counter_visible_items int,analysis_count_limited boolean);
 create table public.pdv_temporal_sessions(organization_id uuid,camera_id uuid,session_id uuid,digest text,state text,expires_at timestamptz);
 create table public.pdv_counter_review_runs(clip_id uuid primary key,organization_id uuid,is_test boolean,source_video_sha256 text,source_digest text,state text,visible_items int,published_at timestamptz,finished_at timestamptz,created_at timestamptz,reason text,provider_usage jsonb);
 create table public.pdv_counter_review_controls(organization_id uuid,test_clip_id uuid,auto_enabled_at timestamptz,verified_review_at timestamptz,allow_inconclusive_canary boolean,test_previous_zone_hash text);
 create table public.audit_logs(id bigint generated always as identity primary key,organization_id uuid,actor_user_id uuid,action text,entity_type text,entity_id text,metadata jsonb,created_at timestamptz default now());
 `);
 await db.exec(readFileSync("supabase/migrations/20261214211134_pdv_legacy_multipart_consolidated_review.sql","utf8"));
 await db.exec(readFileSync("supabase/migrations/20261214211438_pdv_legacy_multipart_restrict_canary_source.sql","utf8"));
 const config={version:1,enabled:true,moduleId:module,cameraId:camera,effectiveFrom:from};
 const metadata={pdvCountingProfile:{...config,mode:"continuous_passage_v1"},pdvLegacyMultipartReview:config,pdvLegacyMultipartCanarySales:["101","102"]};
 await db.query("insert into agent_pdv_modules values($1,$2,$3,'1','syndata',true,false,now(),null)",[module,org,agent]);
 await db.query("insert into agent_pdv_terminals values($1,'1',$2,$3)",[module,camera,zone]);
 await db.query("insert into billing_accounts values($1,$2)",[org,JSON.stringify(metadata)]);
 await db.query("insert into pdv_temporal_gates values($1,true)",[org]);
 const receipt=JSON.stringify({registeredUnits:"5.000",cancelledUnits:"0.000",hasPaymentRecord:true,isReversed:false,fiscalDetails:{items:[{unit:"UN",cancelledQuantity:"0.000"}]}});
 for(const [sale,n] of [["101",2],["102",3],["103",1],["104",2]] as const){
 await db.query("insert into agent_pdv_receipts values($1,'1',$2,1,$3,now())",[module,sale,receipt]);
 for(let i=0;i<n;i++){
 const id="20000000-0000-4000-8000-"+(Number(sale)*100+i).toString().padStart(12,"0");
 await db.query("insert into pdv_sale_clips values($1,$2,$3,$4,$5,$6,$6,'1','1',$7,$8,$9,'ready',now()+interval '1 day',$10,100000,60,now()+$8::int*interval '1 minute',now()+($8::int+1)*interval '1 minute','analyzed',true,$11,null,false)",[id,org,module,agent,camera,zone,sale,i,n,id.replaceAll("-","").padEnd(64,"a"),n===1?5:null]);
 }}
 const resolve=async(sale:string)=>(await db.query<{d:any}>("select public.pdv_local_visual_resolution_v1($1,$2,'1',$3) d",[org,module,sale])).rows[0]!.d;
 const claim=async()=>(await db.query<{d:any}>("select public.claim_legacy_pdv_multipart_v1($1,$2,$3,$4) d",[org,module,camera,from])).rows[0]!.d;
 assert.equal((await resolve("103")).matched,true);
 assert.equal((await resolve("101")).thirdPending,true);
 assert.equal((await db.query<{d:any}>("select public.pdv_legacy_multipart_source_v1($1,$2,\'1\',\'104\') d",[org,module])).rows[0]!.d,null);
 assert.equal((await resolve("104")).thirdPending,false);
 const job=await claim();assert.ok(job);assert.equal(job.clips.length,job.saleId==="101"?2:3);
 assert.equal(await claim(),null);
 const outcome={stage:1,reports:[{count:5}],final:{state:"compatible",found:5}};
 await db.query("insert into audit_logs(organization_id,action,entity_type,entity_id,metadata) values($1,'pdv_legacy_multipart_result_v1','pdv_sale',$2,$3)",[org,job.key,JSON.stringify({permit:job.permit,revision:job.revision,clips:job.clips,outcome})]);
 assert.equal((await resolve(job.saleId)).matched,true);
 const other=await claim();assert.ok(other);assert.notEqual(other.saleId,job.saleId);
 await db.query("update pdv_sale_clips set status='pending' where sale_id=$1 and part_index=1",[other.saleId]);
 assert.equal((await db.query<{d:any}>("select public.pdv_legacy_multipart_source_v1($1,$2,'1',$3) d",[org,module,other.saleId])).rows[0]!.d,null);
 assert.equal((await db.query<{allowed:boolean}>("select has_function_privilege('anon','public.claim_legacy_pdv_multipart_v1(uuid,uuid,uuid,text)','execute') allowed")).rows[0]!.allowed,false);
 }finally{await db.close();}
});
