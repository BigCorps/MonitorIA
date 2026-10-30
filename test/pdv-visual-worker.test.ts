import test from "node:test";
import assert from "node:assert/strict";
import {runVisualWorkerOnce} from "../src/pdv-legal/visual-worker";
import {createVisualJobSpec,visualJobSpecDigest} from "../src/pdv-legal/visual-job-spec";
const org="00000000-0000-4000-8000-000000000001",id="00000000-0000-4000-8000-000000000002",token="00000000-0000-4000-8000-000000000003";
const deadline="2099-10-27T12:00:00.000Z";
const manifest={version:1,organizationId:org,sessionId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"ABC",authorizationReference:"ref",startedAt:"2026-10-27T12:00:00Z",endedAt:"2026-10-27T12:00:01Z",deadline,clockOffsetSeconds:0,clockUncertaintyMs:0,unitsComparable:false,sessionWindowComplete:false,sessions:[{id,startedAt:"2026-10-27T12:00:00Z",endedAt:"2026-10-27T12:00:01Z"}],zone:[{x:0,y:0},{x:1,y:0},{x:1,y:1}],direction:"left-to-right",clips:[{assetId:id,filePath:"/private/evidence.mp4",clipStartedAt:"2026-10-27T12:00:00Z",sha256:"a".repeat(64)}],sales:[]};
const result={version:1,organizationId:org,sessionId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"ABC",evidenceIds:[id],status:"inconclusive",validation:"experimental_not_homologated",skuIdentification:"none",reason:"video_gap",metrics:{frames:4,providerCalls:0,providerCostUsd:0,computeCostUsd:null}};
const spec=createVisualJobSpec(manifest,manifest.clips);
const resolved={spec,localEvidence:manifest.clips.map(c=>({assetId:c.assetId,sha256:c.sha256,filePath:c.filePath}))};
function context(){let reason:unknown=null,processed=0,retries=0;return {get reason(){return reason;},get processed(){return processed;},get retries(){return retries;},deps:{organizationId:org,enabled:true,
 rpc:async(name:string,args:Record<string,unknown>)=>({data:name.endsWith("claim")?[{job_id:id,token,session_id:id,camera_id:id,input_digest:visualJobSpecDigest(spec),deadline}]:name.endsWith("retry")?((retries++),true):((reason=args.p_reason),true),error:null}),
 resolveAuthorized:async()=>resolved,process:async(_manifest:unknown)=>{processed++;return result;}}};}
test("worker usa fila e somente registra resultado inconclusivo",async()=>{const c=context();assert.deepEqual(await runVisualWorkerOnce(c.deps),{status:"recorded"});assert.equal(c.reason,"video_gap");assert.equal(c.processed,1);});
test("sem autorização ou com manifesto alterado não processa vídeo",async()=>{for(const value of [null,{...resolved,spec:{...spec,cameraId:org}}]){const c=context();c.deps.resolveAuthorized=async()=>value as typeof resolved;assert.equal((await runVisualWorkerOnce(c.deps)).status,"recorded");assert.equal(c.processed,0);assert.equal(c.reason,"processing_failed");}});
test("desligado não acessa banco",async()=>{const c=context();c.deps.enabled=false;assert.equal((await runVisualWorkerOnce(c.deps)).status,"off");assert.equal(c.processed,0);});

test("foreign or malformed processor output is never recorded as successful analysis",async()=>{for(const output of [{...result,organizationId:id},{status:"inconclusive",reason:"video_gap"},{...result,evidenceIds:[org]}]){const c=context();c.deps.process=async()=>output as typeof result;assert.equal((await runVisualWorkerOnce(c.deps)).status,"recorded");assert.equal(c.reason,"processing_failed");}});

test("falha transitória agenda retry sem concluir resultado",async()=>{
 for(const operation of ["resolveAuthorized","process"] as const){
  const c=context();c.deps[operation]=async()=>{throw new Error("private failure");};
  assert.equal((await runVisualWorkerOnce(c.deps)).status,"unavailable");
  assert.equal(c.reason,null);assert.equal(c.retries,1);
 }
});
test("especificação imutável aceita caminho local renovado e valida checksum",async()=>{
 const c=context();let received:unknown;
 c.deps.resolveAuthorized=async()=>({...resolved,localEvidence:resolved.localEvidence.map(e=>({...e,filePath:"/private/new-location.mp4"}))});
 c.deps.process=async value=>{received=value;return result;};
 assert.equal((await runVisualWorkerOnce(c.deps)).status,"recorded");
 assert.equal((received as typeof manifest).clips[0]!.filePath,"/private/new-location.mp4");
 const bad=context();bad.deps.resolveAuthorized=async()=>({...resolved,localEvidence:resolved.localEvidence.map(e=>({...e,sha256:"b".repeat(64)}))});
 assert.equal((await runVisualWorkerOnce(bad.deps)).status,"recorded");assert.equal(bad.processed,0);assert.equal(bad.reason,"processing_failed");
});
