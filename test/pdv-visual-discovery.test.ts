import test from "node:test";
import assert from "node:assert/strict";
import type {SupabaseClient} from "@supabase/supabase-js";
import {discoverVisualJob,type VisualDiscoveryDependencies} from "../src/pdv-legal/visual-discovery";
const id="00000000-0000-4000-8000-000000000001",hash="a".repeat(64),start="2026-10-27T12:00:00Z",end="2026-10-27T12:00:01Z";
function setup(){let sessionQuery=0,queued=0;let lastArgs:Record<string,unknown>={};const queries:{table:string;eq:unknown[][];aborted:boolean}[]=[];
 const data:Record<string,unknown>={pdv_visual_jobs:[],pdv_legal_camera_bindings:{branch_code:"37766",terminal_id:"ABC",zone_id:id},camera_entitlements:{monitoring_allowed:true,capture_ends_at:null},pdv_legal_connections:{status:"paused"},camera_zones:{camera_profile_id:id,polygon:[{x:0,y:0},{x:1,y:0},{x:1,y:1}]},operational_session_events:[{event_id:id}],camera_profiles:{id},events:[{id}],storage_assets:[{id,content_sha256:hash,expires_at:null}],pdv_legal_sale_records:[]};
 const admin={from(table:string){const record={table,eq:[] as unknown[][],aborted:false};queries.push(record);const value=table==="operational_sessions"?(sessionQuery++===0?[{id,camera_id:id,started_at:start,ended_at:end}]:[{id,started_at:start,ended_at:end}]):data[table];const chain:Record<string,unknown>={};for(const method of ["select","not","gte","order","limit","in","is","gt","lte","or"]){chain[method]=()=>chain;}chain.eq=(...args:unknown[])=>{record.eq.push(args);return chain;};chain.abortSignal=()=>{record.aborted=true;return chain;};chain.maybeSingle=()=>Promise.resolve({data:value,error:null});chain.then=(done:(v:unknown)=>unknown)=>Promise.resolve({data:table==="pdv_legal_camera_bindings"?[{camera_id:id}]:value,error:null}).then(done);return chain;}} as unknown as SupabaseClient;
 const deps:VisualDiscoveryDependencies={enabled:true,organizationId:id,authorizationReference:"written",terminalInventory:JSON.stringify([{organizationId:id,branchId:"37766",terminalIds:["ABC"]}]),admin,rpc:async(name,args)=>{assert.equal(name,"pdv_visual_enqueue_spec");assert.equal(args.p_org,id);queued++;lastArgs=args;return {data:id,error:null};},signal:new AbortController().signal,now:()=>Date.parse("2026-10-27T13:00:00Z"),loadCalibration:async()=>({calibration:{source:"measured",measuredAt:start,clockOffsetSeconds:0,uncertaintyMs:100},direction:"left-to-right",clipTimings:[{assetId:id,sha256:hash,clipStartedAt:start,source:"observed_calibrated_pts"}]})};return {deps,data,queries,get queued(){return queued;},get lastArgs(){return lastArgs;}};}
test("trusted discovery queues minimized candidate using observed calibration",async()=>{const c=setup();assert.equal((await discoverVisualJob(c.deps)).status,"queued");assert.equal(c.queued,1);assert.ok(c.queries.every(q=>q.eq.some(([name,value])=>name==="organization_id"&&value===id)&&q.aborted));});
test("OFF, missing calibration, changed evidence or existing job never queue",async()=>{
 const off=setup();off.deps.enabled=false;assert.equal((await discoverVisualJob(off.deps)).status,"off");assert.equal(off.queries.length,0);
 for(const mode of ["calibration","hash","existing"]){const c=setup();if(mode==="calibration")c.deps.loadCalibration=async()=>null;if(mode==="hash")c.data.storage_assets=[{id,content_sha256:"b".repeat(64),expires_at:null}];if(mode==="existing")c.data.pdv_visual_jobs=[{id}];assert.equal((await discoverVisualJob(c.deps)).status,"not_ready");assert.equal(c.queued,0);}
});

test("late snapshot changes create bounded revisions, unchanged digest does not",async()=>{
 const first=setup();assert.equal((await discoverVisualJob(first.deps)).status,"queued");
 const digest=first.lastArgs.p_digest;
 const same=setup();same.data.pdv_visual_jobs=[{id,revision:1,state:"done",input_digest:digest}];
 assert.equal((await discoverVisualJob(same.deps)).status,"not_ready");assert.equal(same.queued,0);
 const changed=setup();changed.data.pdv_visual_jobs=[{id,revision:1,state:"done",input_digest:"0".repeat(64)}];
 assert.equal((await discoverVisualJob(changed.deps)).status,"queued");assert.equal(changed.lastArgs.p_revision,2);
 const active=setup();active.data.pdv_visual_jobs=[{id,revision:1,state:"leased",input_digest:"0".repeat(64)}];assert.equal((await discoverVisualJob(active.deps)).status,"not_ready");
 const capped=setup();capped.data.pdv_visual_jobs=[1,2,3].map(revision=>({id,revision,state:"done",input_digest:"0".repeat(64)}));assert.equal((await discoverVisualJob(capped.deps)).status,"not_ready");
});
