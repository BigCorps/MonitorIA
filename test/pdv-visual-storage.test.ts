import test from "node:test";
import assert from "node:assert/strict";
import { readLegacyPdvSql } from "./support/pdv-legacy-sql";
import {PGlite} from "@electric-sql/pglite";
import {createVisualJobSpec,visualJobSpecDigest} from "../src/pdv-legal/visual-job-spec";
import {makeVisualStorage} from "../src/pdv-legal/visual-storage";
const id="00000000-0000-4000-8000-000000000001";
const clip={assetId:id,filePath:"/private/a.mp4",sha256:"a".repeat(64),clipStartedAt:"2026-10-27T12:00:00Z"};
const manifest={version:1,organizationId:id,sessionId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"ABC",authorizationReference:"ref",startedAt:"2026-10-27T12:00:00Z",endedAt:"2026-10-27T12:00:01Z",deadline:"2099-10-27T12:00:00Z",clockOffsetSeconds:0,clockUncertaintyMs:0,unitsComparable:false,sessionWindowComplete:false,sessions:[{id,startedAt:"2026-10-27T12:00:00Z",endedAt:"2026-10-27T12:00:01Z"}],zone:[{x:0,y:0},{x:1,y:0},{x:1,y:1}],direction:"left-to-right",clips:[clip],sales:[]};
const verified=[{assetId:id,sha256:clip.sha256,clipStartedAt:clip.clipStartedAt}];

test("persistência atômica: OFF, spec imutável, resultado cercado e métricas",async()=>{
 const db=new PGlite();try{
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
 create table organizations(id uuid primary key);create table cameras(id uuid primary key,organization_id uuid);
 create table operational_sessions(id uuid primary key,organization_id uuid,camera_id uuid,ended_at timestamptz);`);
 for (const name of [
  "20261027190220_pdv_visual_queue_off.sql",
  "20261027194524_pdv_visual_retry_off.sql",
  "20261028010751_pdv_visual_storage_off.sql",
 ] as const) await db.exec(readLegacyPdvSql(name));
 await db.query("insert into organizations values($1)",[id]);await db.query("insert into cameras values($1,$1)",[id]);await db.query("insert into operational_sessions values($1,$1,$1,now())",[id]);
 await db.query("insert into pdv_visual_pilot_gates(organization_id) values($1)",[id]);
 const spec=createVisualJobSpec(manifest,verified),digest=visualJobSpecDigest(spec);
 const enqueue=async(d=digest,s:unknown=spec)=>(await db.query<{id:string|null}>("select pdv_visual_enqueue_spec($1,$1,$1,1,$2,now()+interval '1 hour',$3::jsonb) id",[id,d,JSON.stringify(s)])).rows[0]!.id;
 assert.equal(await enqueue(),null);await db.query("update pdv_visual_pilot_gates set enabled=true");
 const jobId=await enqueue();assert.ok(jobId);assert.equal(await enqueue(),jobId);
 assert.equal(await enqueue(digest,{...spec,terminalId:"CHANGED"}),null);
 const job=(await db.query<{job_id:string;token:string}>("select * from pdv_visual_claim($1,150)",[id])).rows[0]!;
 assert.ok(job);
 const report={version:1,organizationId:id,sessionId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"ABC",evidenceIds:[id],status:"inconclusive",validation:"experimental_not_homologated",skuIdentification:"none",reason:"model_not_homologated",metrics:{frames:20,providerCalls:0,providerCostUsd:0,computeCostUsd:null,wallMs:123,cpuMs:100}};
 const commit=async(token:string,value:unknown=report)=>(await db.query<{ok:boolean}>("select pdv_visual_commit_result($1,$2,$3,$4::jsonb) ok",[id,jobId,token,JSON.stringify(value)])).rows[0]!.ok;
 assert.equal(await commit(id),false);assert.equal(await commit(job.token,{...report,cameraId:"00000000-0000-4000-8000-000000000009"}),false);
 assert.equal(await commit(job.token,{...report,metrics:{...report.metrics,wallMs:-1}}),false);
 assert.equal(await commit(job.token,{...report,evidenceIds:[]}),false);
 assert.equal(await commit(job.token,{...report,organizationId:"00000000-0000-4000-8000-000000000009"}),false);
 assert.equal(await commit(job.token),true);assert.equal(await commit(job.token),false);
 const rows=await db.query<{result:typeof report}>("select result from pdv_visual_job_results where job_id=$1",[jobId]);assert.equal(rows.rows[0]!.result.metrics.wallMs,123);
 const grants=await db.query<{ok:boolean}>("select has_table_privilege('authenticated','pdv_visual_job_results','SELECT') ok");assert.equal(grants.rows[0]!.ok,false);
 }finally{await db.close();}
});
test("adapter recusa especificação de outra organização antes de gravar",async()=>{
 const spec=createVisualJobSpec(manifest,verified);let calls=0;
 const store=makeVisualStorage(async()=>{calls++;return {data:null,error:null};},id);
 await assert.rejects(()=>store.enqueueSpec({...spec,organizationId:"00000000-0000-4000-8000-000000000009"},1,"2026-10-28T12:00:00Z"));assert.equal(calls,0);
});
