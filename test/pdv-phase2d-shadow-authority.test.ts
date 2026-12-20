import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import type {SupabaseClient} from "@supabase/supabase-js";
import {createPhase2dShadowAuthority,type ShadowCanonicalPolicy} from "../src/pdv-legal/phase2d-shadow-authority";
import type {ShadowProof} from "../src/pdv-legal/phase2d-shadow-transport";
import type {SaleGallery} from "../src/pdv-legal/sale-display-gallery-policy";

function fixture(){
 const now=Date.parse("2026-12-20T17:00:00Z"),iso=(n:number)=>new Date(n).toISOString(),id=():string=>randomUUID();
 const p:ShadowProof={jobId:id(),requestId:id(),workerFingerprint:"b".repeat(64),requestDeadline:now+25000,windowDeadline:now+600000};
 const lease=id(),sha="a".repeat(64),gallery:SaleGallery={version:1,videoSha256:sha,frames:(["start","middle","end"] as const).map((role,i)=>({role,offsetMs:i*2000,sha256:"c".repeat(64),byteSize:2048}))};
 const snap={clipId:id(),organizationId:id(),cameraId:id(),agentId:id(),moduleId:id(),anchorZoneId:id(),anchorProfileId:id(),effectiveZoneId:id(),effectiveProfileId:id(),analysisZoneId:id(),analysisProfileId:id(),anchorPolygon:[],effectivePolygon:[],analysisPolygon:[],provider:"syndata",partIndex:0,partCount:1,branchCode:"1",terminalId:"1",saleId:"synthetic",sha256:sha,etag:'"'+"d".repeat(32)+'"',byteSize:12000,gallery,sourceUntil:iso(now+3600000),authorityUntil:iso(now+3600000),requestedStartAt:iso(now-60000),requestedEndAt:iso(now)};
 const row={id:p.jobId,clip_id:snap.clipId,expected_snapshot:snap,not_before:iso(now-1000),expires_at:iso(p.windowDeadline),state:"pending"};
 const grant={state:"granted",jobId:p.jobId,leaseId:lease,clipId:snap.clipId,organizationId:snap.organizationId,cameraId:snap.cameraId,sha256:sha,etag:snap.etag,byteSize:snap.byteSize,requestedDurationSeconds:60,leaseUntil:iso(now+120000),sourceUntil:snap.sourceUntil,authorityUntil:snap.authorityUntil};
 let rpcData:unknown=grant,fail=false,policyOK=true,geomError=false;
 const calls:string[]=[],filters:Record<string,unknown>={},policy:ShadowCanonicalPolicy={
  async authorizeLocalPdvClip(_db,org,clip){calls.push("authorize");assert.equal(org,snap.organizationId);assert.equal(clip.zone_id,snap.anchorZoneId);assert.equal(clip.provider,"syndata");return policyOK;},
  parseTemporalZone(profile,zone){calls.push("geometry");assert.ok([snap.anchorProfileId,snap.effectiveProfileId,snap.analysisProfileId].includes(profile));assert.ok([snap.anchorZoneId,snap.effectiveZoneId,snap.analysisZoneId].includes(zone));if(geomError)throw Error("invalid geometry");},
 };
 const db={from(){const builder={select(){return builder;},eq(k:string,v:unknown){filters[k]=v;return builder;},abortSignal(s:AbortSignal){assert.ok(s instanceof AbortSignal);return builder;},async maybeSingle(){return {data:row,error:null};}};return builder;},
 rpc(_name:string,args:Record<string,unknown>){calls.push("rpc");assert.equal(args.p_snapshot,snap);assert.equal(args.p_job,p.jobId);assert.equal(args.p_worker,p.workerFingerprint);return {async abortSignal(s:AbortSignal){assert.ok(s instanceof AbortSignal);if(fail)throw Error("timeout secret");return {data:rpcData,error:null};}};}
 } as unknown as SupabaseClient;
 return {p,lease,sha,gallery,snap,row,grant,calls,filters,policy,now,authority:createPhase2dShadowAuthority(db,policy,()=>now),setData:(r:unknown)=>{rpcData=r;},setFail:()=>{fail=true;},deny:()=>{policyOK=false;},badGeometry:()=>{geomError=true;}};
}
test("2D shadow database adapter: canonical policy and exact snapshot before claim/seal/complete",async()=>{
 const f=fixture(),g=await f.authority.claimAuthorized(f.p,f.lease);assert.ok(g);
 assert.deepEqual(f.calls,["geometry","geometry","geometry","authorize","rpc"]);assert.equal(f.filters.worker_fingerprint,f.p.workerFingerprint);
 f.row.state="granted";f.setData({state:"delivered"});
 assert.equal(await f.authority.sealDelivery(f.p,{...g,cameraId:randomUUID()},f.now+45000),false);
 assert.equal(await f.authority.sealDelivery(f.p,g,f.now+45000),true);
 f.row.state="delivered";f.setData({state:"verified"});
 assert.equal(await f.authority.completeAuthorized({...f.p,requestId:randomUUID(),leaseId:f.lease,byteSize:12000,videoSha256:f.sha,gallery:f.gallery}),true);
});
test("2D shadow database adapter: invalid state, policy, geometry, grant or timeout fails closed",async()=>{
 for(const variant of ["state","window","geometry","deny","grant","timeout","bad-etag"]){
  const f=fixture();
  if(variant==="state")f.row.state="revoked";
  if(variant==="window")f.row.expires_at=new Date(f.p.windowDeadline+1).toISOString();
  if(variant==="geometry")f.badGeometry();
  if(variant==="deny")f.deny();
  if(variant==="grant")f.setData({...f.grant,cameraId:randomUUID()});
  if(variant==="timeout")f.setFail();
  if(variant==="bad-etag")f.snap.etag="*";
  assert.equal(await f.authority.claimAuthorized(f.p,f.lease),null,variant);
  if(!["grant","timeout"].includes(variant))assert.ok(!f.calls.includes("rpc"),variant);
 }
});
