import test from "node:test";
import assert from "node:assert/strict";
import {runVisualWorkerOnce,visualManifestDigest} from "../src/pdv-legal/visual-worker";
const org="00000000-0000-4000-8000-000000000001",id="00000000-0000-4000-8000-000000000002",token="00000000-0000-4000-8000-000000000003";
const deadline="2099-10-27T12:00:00.000Z";
const manifest={version:1,organizationId:org,sessionId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"ABC",authorizationReference:"ref",startedAt:"2026-10-27T12:00:00Z",endedAt:"2026-10-27T12:00:01Z",deadline,clockOffsetSeconds:0,clockUncertaintyMs:0,unitsComparable:false,sessionWindowComplete:false,sessions:[{id,startedAt:"2026-10-27T12:00:00Z",endedAt:"2026-10-27T12:00:01Z"}],zone:[{x:0,y:0},{x:1,y:0},{x:1,y:1}],direction:"left-to-right",clips:[{assetId:id,filePath:"/private/evidence.mp4",clipStartedAt:"2026-10-27T12:00:00Z",sha256:"a".repeat(64)}],sales:[]};
function context(){let reason:unknown=null,processed=0;return {get reason(){return reason;},get processed(){return processed;},deps:{organizationId:org,enabled:true,
 rpc:async(name:string,args:Record<string,unknown>)=>({data:name.endsWith("claim")?[{job_id:id,token,session_id:id,camera_id:id,input_digest:visualManifestDigest(manifest),deadline}]:((reason=args.p_reason),true),error:null}),
 resolveAuthorized:async()=>manifest,process:async()=>{processed++;return {status:"inconclusive",reason:"video_gap"};}}};}
test("worker usa fila e somente registra resultado inconclusivo",async()=>{const c=context();assert.deepEqual(await runVisualWorkerOnce(c.deps),{status:"recorded"});assert.equal(c.reason,"video_gap");assert.equal(c.processed,1);});
test("sem autorização ou com manifesto alterado não processa vídeo",async()=>{for(const value of [null,{...manifest,cameraId:org}]){const c=context();c.deps.resolveAuthorized=async()=>value as typeof manifest;assert.equal((await runVisualWorkerOnce(c.deps)).status,"recorded");assert.equal(c.processed,0);assert.equal(c.reason,"processing_failed");}});
test("desligado não acessa banco",async()=>{const c=context();c.deps.enabled=false;assert.equal((await runVisualWorkerOnce(c.deps)).status,"off");assert.equal(c.processed,0);});
