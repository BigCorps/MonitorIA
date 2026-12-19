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
 create table public.pdv_counter_review_runs(clip_id uuid primary key,organization_id uuid,is_test boolean,source_video_sha256 text,source_digest text,state text default 'running',visible_items int,published_at timestamptz,finished_at timestamptz,created_at timestamptz default now(),reason text,provider_usage jsonb);
 create table public.pdv_counter_review_controls(organization_id uuid,test_clip_id uuid,auto_enabled_at timestamptz,verified_review_at timestamptz,allow_inconclusive_canary boolean,test_previous_zone_hash text);
 create table public.audit_logs(id bigint generated always as identity primary key,organization_id uuid,actor_user_id uuid,action text,entity_type text,entity_id text,metadata jsonb,created_at timestamptz default now());
 `);
 await db.exec(readFileSync("supabase/migrations/20261214211134_pdv_legacy_multipart_consolidated_review.sql","utf8"));
 await db.exec(readFileSync("supabase/migrations/20261214211438_pdv_legacy_multipart_restrict_canary_source.sql","utf8"));
 await db.exec(readFileSync("supabase/migrations/20261214234054_pdv_visual_review_recover_abandoned_permits.sql","utf8"));
 await db.exec(readFileSync("supabase/migrations/20261214234222_pdv_multipart_idempotent_result.sql","utf8"));
 await db.exec(readFileSync("supabase/migrations/20261214234424_pdv_multipart_bounded_deferral.sql","utf8"));
 await db.exec(readFileSync("supabase/migrations/20261214234805_pdv_multipart_live_only_admission.sql","utf8"));
 await db.exec(readFileSync("supabase/migrations/20261215125244_pdv_retry_pre_provider_failure_and_bound_pending.sql","utf8"));
 await db.exec("alter table public.agent_pdv_modules add column site_id uuid; create table public.cameras(id uuid,organization_id uuid,site_id uuid)");
 await db.exec(readFileSync("supabase/migrations/20261215153102_pdv_visual_materialize_repeated_resolution.sql","utf8"));
 await db.exec(readFileSync("supabase/migrations/20261215153220_pdv_materialize_page_and_review_candidates.sql","utf8"));
 await db.exec("create schema private; grant usage on schema private to service_role");
 await db.exec(readFileSync("supabase/migrations/20261219201520_pdv_module_scoped_analysis_policies.sql","utf8"));
 const config={version:1,enabled:true,moduleId:module,cameraId:camera,effectiveFrom:from};
 const metadata={pdvCountingProfile:{...config,mode:"continuous_passage_v1"},pdvLegacyMultipartReview:config,pdvLegacyMultipartLiveFrom:from,pdvLegacyMultipartCanarySales:["101","102"]};
 await db.query("insert into agent_pdv_modules values($1,$2,$3,'1','syndata',true,false,now(),null)",[module,org,agent]);
 await db.query("update agent_pdv_modules set site_id=$1 where id=$2",[org,module]);
 await db.query("insert into cameras values($1,$2,$2)",[camera,org]);
 await db.query("insert into agent_pdv_terminals values($1,'1',$2,$3)",[module,camera,zone]);
 await db.query("insert into billing_accounts values($1,$2)",[org,JSON.stringify(metadata)]);
 await db.query("insert into pdv_temporal_gates values($1,true)",[org]);
 const receipt=JSON.stringify({registeredUnits:"5.000",cancelledUnits:"0.000",hasPaymentRecord:true,isReversed:false,fiscalDetails:{items:[{unit:"UN",cancelledQuantity:"0.000"}]}});
 for(const [sale,n] of [["101",2],["102",3],["103",1],["104",2],["105",1]] as const){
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
 const live=async(clip:string)=>(await db.query<{ok:boolean}>("select public.pdv_legacy_multipart_live_v1($1,$2) ok",[org,clip])).rows[0]!.ok;
 assert.equal(await live(job.clips[0].id),true);
 const outcome={stage:1,reports:[{count:5}],final:{state:"compatible",found:5}};
 const resultMetadata={permit:job.permit,revision:job.revision,clips:job.clips,outcome};
 const finish=async(data:unknown)=>(await db.query<{ok:boolean}>("select public.finish_legacy_pdv_multipart_v1($1,$2,$3) ok",[org,job.permit,JSON.stringify(data)])).rows[0]!.ok;
 assert.equal(await finish({...resultMetadata,revision:999}),false);
 assert.equal(await finish(resultMetadata),true);
 assert.equal(await finish(resultMetadata),true);
 assert.equal((await db.query<{n:number}>("select count(*)::int n from audit_logs where action='pdv_legacy_multipart_result_v1' and metadata->>'permit'=$1",[job.permit])).rows[0]!.n,1);
 assert.equal((await resolve(job.saleId)).matched,true);
 assert.equal(await live(job.clips[0].id),true);
 const other=await claim();assert.ok(other);assert.notEqual(other.saleId,job.saleId);
 await db.query("update audit_logs set created_at=now()-interval '7 minutes' where id=$1",[other.permit]);
 assert.equal(await live(other.clips[0].id),false,"an expired joint reservation releases the prior worker");
 const retried=await claim();assert.ok(retried);assert.equal(retried.saleId,other.saleId);assert.notEqual(retried.permit,other.permit);
 await db.query("update audit_logs set created_at=now()-interval '7 minutes' where id=$1",[retried.permit]);
 assert.equal(await claim(),null,"at most one orphan retry per exact revision and manifest");
 assert.equal(await live(other.clips[0].id),false);
 const seed="20000000-0000-4000-8000-"+String(10300).padStart(12,"0");
 const clip="20000000-0000-4000-8000-"+String(10500).padStart(12,"0");
 const dg="b".repeat(64),video=clip.replaceAll("-","").padEnd(64,"a");
 await db.query("update pdv_sale_clips set analysis_probable_items=1 where id=$1",[clip]);
 await db.query("insert into pdv_counter_review_controls values($1,$2,now()-interval '1 day',null,true,$3)",[org,seed,dg]);
 await db.query("insert into pdv_counter_review_runs(clip_id,organization_id,is_test,source_video_sha256,source_digest,state,finished_at,reason,provider_usage) values($1,$2,true,$3,$4,'inconclusive',now(),'no_corroboration',$5)",[seed,org,seed.replaceAll("-","").padEnd(64,"a"),dg,JSON.stringify({status:"known",providerCalls:1})]);
 await db.query("insert into pdv_temporal_sessions values($1,$2,$3,$4,'done',now()+interval '1 day')",[org,camera,clip,dg]);
 await db.query("insert into pdv_counter_review_runs(clip_id,organization_id,is_test,source_video_sha256,source_digest,created_at) values($1,$2,false,$3,$4,now()-interval '7 minutes')",[clip,org,video,dg]);
 const retryCounter=async()=>(await db.query<{clip_id:string}>("select * from public.claim_pdv_counter_review($1)",[org])).rows;
 assert.equal((await retryCounter())[0]?.clip_id,clip);
 assert.equal((await retryCounter()).length,0);
 assert.equal((await db.query<{n:number}>("select count(*)::int n from audit_logs where action='pdv_counter_review_retry_v1' and entity_id=$1",[clip])).rows[0]!.n,1);
 await db.query("update pdv_counter_review_runs set created_at=now()-interval '7 minutes' where clip_id=$1",[clip]);
 assert.equal((await retryCounter()).length,0);
 assert.equal((await db.query<{state:string}>("select state from pdv_counter_review_runs where clip_id=$1",[clip])).rows[0]!.state,"failed");
 await db.query("update pdv_sale_clips set status='pending' where sale_id=$1 and part_index=1",[other.saleId]);
 assert.equal((await db.query<{d:any}>("select public.pdv_legacy_multipart_source_v1($1,$2,'1',$3) d",[org,module,other.saleId])).rows[0]!.d,null);
 assert.equal((await db.query<{allowed:boolean}>("select has_function_privilege('anon','public.claim_legacy_pdv_multipart_v1(uuid,uuid,uuid,text)','execute') allowed")).rows[0]!.allowed,false);
 // Only an explicitly preserved historical result and receipts after the cutover are admitted.
 const liveOnly:Record<string,unknown>={...metadata,pdvLegacyMultipartHistoricalSales:[job.saleId],pdvLegacyMultipartLiveFrom:"2099-01-01T00:00:00Z"};
 delete liveOnly.pdvLegacyMultipartCanarySales;
 await db.query("update billing_accounts set metadata=$2 where organization_id=$1",[org,JSON.stringify(liveOnly)]);
 const source=async(sale:string)=>(await db.query<{d:any}>("select public.pdv_legacy_multipart_source_v1($1,$2,'1',$3) d",[org,module,sale])).rows[0]!.d;
 assert.ok(await source(job.saleId));
 assert.equal(await source("104"),null);
 assert.equal((await resolve(job.saleId)).matched,true);
 liveOnly.pdvLegacyMultipartLiveFrom=from;
 await db.query("update billing_accounts set metadata=$2 where organization_id=$1",[org,JSON.stringify(liveOnly)]);
 assert.ok(await source("104"));
 assert.equal(await live((await source("104")).clips[0].id),true);
 const tech=await claim();assert.equal(tech?.saleId,"104");
 const failure={permit:tech.permit,revision:tech.revision,clips:tech.clips,outcome:null,reason:"joint_frame_missing",providerAttempts:0,evidence:[]};
 assert.equal((await db.query<{ok:boolean}>("select public.finish_legacy_pdv_multipart_v1($1,$2,$3) ok",[org,tech.permit,JSON.stringify(failure)])).rows[0]!.ok,true);
 assert.equal(await claim(),null);
 await db.query("update audit_logs set created_at=now()-interval '7 minutes' where id=$1",[tech.permit]);
 const second=await claim();assert.equal(second?.saleId,"104");assert.notEqual(second.permit,tech.permit);
 await db.query("update audit_logs set created_at=now()-interval '7 minutes' where id=$1",[second.permit]);
 assert.equal(await claim(),null,"technical retries retain the two-permit ceiling");
 const page=async(review:string,limit:number)=>(await db.query<{d:{total:number;rows:{row:{sale_id:string}}[]}}>("select public.agent_pdv_sales_page_v2($1,array[$2::uuid],now()-interval '1 day',now()+interval '1 day','','all',$3,null,null,null,$4,'older') d",[org,camera,limit,review])).rows[0]!.d;
 const all=await page("all",2);assert.equal(all.total,5);assert.equal(all.rows.length,3);
 const differences=await page("difference",20);
 assert.ok(differences.rows.some(x=>x.row.sale_id==="105"));
 assert.ok(!differences.rows.some(x=>x.row.sale_id==="103"));
 assert.equal(differences.total,differences.rows.length);

 // Same organization, source branch, terminal and sale ID, independent
 // installation. A scoped entry must not borrow old historical/canary data.
 const module2="10000000-0000-4000-8000-000000000012",camera2="10000000-0000-4000-8000-000000000013",agent2="10000000-0000-4000-8000-000000000014",zone2="10000000-0000-4000-8000-000000000015",site2="10000000-0000-4000-8000-000000000016";
 await db.query("insert into agent_pdv_modules(id,organization_id,agent_id,branch_code,provider,enabled,paused,activated_at,site_id) values($1,$2,$3,'1','syndata',true,false,now(),$4)",[module2,org,agent2,site2]);
 await db.query("insert into cameras values($1,$2,$3)",[camera2,org,site2]);
 await db.query("insert into agent_pdv_terminals values($1,'1',$2,$3)",[module2,camera2,zone2]);
 await db.query("insert into agent_pdv_receipts values($1,'1',$2,1,$3,now())",[module2,job.saleId,receipt]);
 for(let i=0;i<2;i++){
  const clip2="30000000-0000-4000-8000-"+String(i+1).padStart(12,"0");
  await db.query("insert into pdv_sale_clips values($1,$2,$3,$4,$5,$6,$6,'1','1',$7,$8,2,'ready',now()+interval '1 day',$9,100000,60,now()+$8::int*interval '1 minute',now()+($8::int+1)*interval '1 minute','analyzed',true,null,null,false)",[clip2,org,module2,agent2,camera2,zone2,job.saleId,i,clip2.replaceAll("-","").padEnd(64,"a")]);
 }
 const source2=async()=>(await db.query<{d:any}>("select public.pdv_legacy_multipart_source_v1($1,$2,'1',$3) d",[org,module2,job.saleId])).rows[0]!.d;
 assert.equal(await source2(),null);
 const a2={...config,moduleId:module2,cameraId:camera2};
 const settings2={moduleId:module2,cameraId:camera2,pdvCountingProfile:{...a2,mode:"continuous_passage_v1"},pdvLegacyMultipartReview:a2,pdvLegacyMultipartLiveFrom:"2099-01-01T00:00:00Z",pdvLegacyMultipartHistoricalSales:[] as string[]};
 const scoped={...liveOnly,pdvModuleProfiles:{[module2]:settings2}};
 const update=()=>db.query("update billing_accounts set metadata=$2 where organization_id=$1",[org,JSON.stringify(scoped)]);
 await update();
 assert.equal(await source2(),null,"U2 cannot inherit U1 historical receipts");
 assert.equal((await resolve(job.saleId)).matched,true,"legacy result unchanged");
 settings2.pdvLegacyMultipartHistoricalSales=[job.saleId];await update();
 const admitted=await source2();assert.ok(admitted);assert.ok(admitted.clips.every((part:{id:string})=>part.id.startsWith("30000000")));
 assert.ok((await source(job.saleId)).clips.every((part:{id:string})=>part.id.startsWith("20000000")));
 const candidates=async()=>(await db.query<{module_id:string,camera_id:string}>("select module_id,camera_id from public.pdv_scoped_review_candidates('pdvLegacyMultipartReview',10)")).rows;
 assert.deepEqual(new Set((await candidates()).map(x=>x.module_id)),new Set([module,module2]));
 await db.query("update agent_pdv_modules set paused=true where id=$1",[module2]);
 assert.deepEqual((await candidates()).map(x=>x.module_id),[module]);
 assert.equal(await source2(),null);
 await db.query("update agent_pdv_modules set paused=false where id=$1",[module2]);
 settings2.cameraId=camera;await update();
 assert.equal(await source2(),null);assert.deepEqual((await candidates()).map(x=>x.module_id),[module]);
 assert.equal((await db.query<{allowed:boolean}>("select has_function_privilege('authenticated','public.pdv_scoped_review_candidates(text,integer)','execute') allowed")).rows[0]!.allowed,false);
 assert.equal((await db.query<{allowed:boolean}>("select has_function_privilege('service_role','public.pdv_scoped_review_candidates(text,integer)','execute') allowed")).rows[0]!.allowed,true);
 assert.equal((await db.query<{allowed:boolean}>("select has_function_privilege('authenticated','private.pdv_module_policy(jsonb,uuid,uuid)','execute') allowed")).rows[0]!.allowed,false);
 assert.equal((await db.query<{allowed:boolean}>("select has_function_privilege('service_role','private.pdv_module_policy(jsonb,uuid,uuid)','execute') allowed")).rows[0]!.allowed,true);
 settings2.cameraId=camera2;
 const many:Record<string,unknown>={...scoped.pdvModuleProfiles};
 for(let i=0;i<11;i++){
  const mid="40000000-0000-4000-8000-"+String(i+1).padStart(12,"0"),cid="50000000-0000-4000-8000-"+String(i+1).padStart(12,"0");
  const cfg={...config,moduleId:mid,cameraId:cid};
  many[mid]={moduleId:mid,cameraId:cid,pdvCountingProfile:{...cfg,mode:"continuous_passage_v1"},pdvLegacyMultipartReview:cfg};
  await db.query("insert into agent_pdv_modules(id,organization_id,agent_id,branch_code,provider,enabled,paused,activated_at,site_id) values($1,$2,$3,'1','syndata',true,false,now(),$4)",[mid,org,agent,org]);
  await db.query("insert into cameras values($1,$2,$2)",[cid,org]);
  await db.query("insert into agent_pdv_terminals values($1,'1',$2,$3)",[mid,cid,zone]);
 }
 await db.query("update billing_accounts set metadata=$2 where organization_id=$1",[org,JSON.stringify({...scoped,pdvModuleProfiles:many})]);
 for(const [kind,limit,expected] of [["pdvCountingProfile",99,11],["pdvLegacyMultipartReview",99,10],["pdvCountingProfile",-1,0],["unknown",10,0]] as const){
  const count=await db.query<{n:number}>("select count(*)::int n from public.pdv_scoped_review_candidates($1,$2)",[kind,limit]);
  assert.equal(count.rows[0]!.n,expected);
 }



 }finally{await db.close();}
});


test("snapshot batches terminal results rather than getting stuck behind forty pending parts",async()=>{
 const db=new PGlite();
 try{
 await db.exec(`
 create role anon; create role authenticated; create role service_role bypassrls;
 create table public.pdv_sale_clips(id uuid,organization_id uuid,camera_id uuid,zone_id uuid,branch_code text,terminal_id text,local_module_id uuid,sale_id text,analysis_summary text,analysis_probable_items int,status text,visual_submitted boolean,analysis_saved_at timestamptz,expires_at timestamptz,created_at timestamptz);
 create table public.pdv_temporal_sessions(organization_id uuid,session_id uuid,camera_id uuid,state text);
 insert into public.pdv_sale_clips
 select ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,'10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000002',null,'1','1',null,n::text,null,null,'ready',true,null,now()+interval '1 day',now()+n*interval '1 second'
 from generate_series(1,48) n;
 update public.pdv_sale_clips set analysis_saved_at=now() where sale_id='44';
 update public.pdv_sale_clips set expires_at=now()-interval '1 day' where sale_id='45';
 update public.pdv_sale_clips set visual_submitted=false where sale_id='46';
 update public.pdv_sale_clips set organization_id='10000000-0000-4000-8000-000000000009' where sale_id='48';
 insert into public.pdv_temporal_sessions select organization_id,id,case when sale_id='47' then '10000000-0000-4000-8000-000000000099'::uuid else camera_id end,case when sale_id::int<=40 then 'pending' when sale_id='42' then 'exhausted' else 'done' end from public.pdv_sale_clips;
 `);
 await db.exec(readFileSync("supabase/migrations/20261216124629_pdv_snapshot_ready_queue.sql","utf8"));
 const rows=await db.query<{sale_id:string}>("select sale_id from public.pdv_sale_snapshot_ready_v1($1)",["10000000-0000-4000-8000-000000000001"]);
 assert.deepEqual(rows.rows.map(r=>r.sale_id),["41","42","43"]);
 const grants=await db.query<{anon_ok:boolean,auth_ok:boolean,service_ok:boolean}>(`select has_function_privilege('anon','public.pdv_sale_snapshot_ready_v1(uuid)','EXECUTE') anon_ok,has_function_privilege('authenticated','public.pdv_sale_snapshot_ready_v1(uuid)','EXECUTE') auth_ok,has_function_privilege('service_role','public.pdv_sale_snapshot_ready_v1(uuid)','EXECUTE') service_ok`);
 assert.deepEqual(grants.rows[0],{anon_ok:false,auth_ok:false,service_ok:true});
 }finally{await db.close();}
});
