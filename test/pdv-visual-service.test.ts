import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {access,readFile} from "node:fs/promises";
import {runVisualServiceOnce,type VisualServiceDependencies} from "../src/pdv-legal/visual-service";
import {createVisualJobSpec,visualJobSpecDigest} from "../src/pdv-legal/visual-job-spec";
const id="00000000-0000-4000-8000-000000000001",bytes=Buffer.from("authorized-test-bytes"),hash=createHash("sha256").update(bytes).digest("hex");
const manifest={version:1,organizationId:id,sessionId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"ABC",authorizationReference:"ref",startedAt:"2026-10-27T12:00:00Z",endedAt:"2026-10-27T12:00:01Z",deadline:"2099-10-27T12:00:00Z",clockOffsetSeconds:0,clockUncertaintyMs:0,unitsComparable:false,sessionWindowComplete:false,sessions:[{id,startedAt:"2026-10-27T12:00:00Z",endedAt:"2026-10-27T12:00:01Z"}],zone:[{x:0,y:0},{x:1,y:0},{x:1,y:1}],direction:"left-to-right",clips:[{assetId:id,filePath:"/irrelevant",sha256:hash,clipStartedAt:"2026-10-27T12:00:00Z"}],sales:[]};
const spec=createVisualJobSpec(manifest,manifest.clips);
function setup(){let committed=0,retries=0,path="",processed=0;const deps:VisualServiceDependencies={enabled:true,organizationId:id,modelPath:"/model",rpc:async(name)=>({error:null,data:name.endsWith("claim")?[{job_id:id,token:id,session_id:id,camera_id:id,input_digest:visualJobSpecDigest(spec),deadline:manifest.deadline}]:((retries++),true)}),storage:{loadSpec:async()=>spec,commitResult:async()=>{committed++;return true;}},openAuthorizedEvidence:async()=>({async *[Symbol.asyncIterator](){yield bytes;}}),process:async(raw)=>{processed++;const value=raw as typeof manifest;path=value.clips[0]!.filePath;assert.deepEqual(await readFile(path),bytes);return {...spec,evidenceIds:[id],status:"inconclusive",validation:"experimental_not_homologated",skuIdentification:"none",reason:"model_not_homologated",metrics:{frames:1,providerCalls:0,providerCostUsd:0,computeCostUsd:null}};}};return {deps,get path(){return path;},get committed(){return committed;},get retries(){return retries;},get processed(){return processed;}};}
test("service composes private evidence, processor and fenced persistence, then removes files",async()=>{const c=setup();assert.equal((await runVisualServiceOnce(c.deps)).status,"recorded");assert.equal(c.committed,1);await assert.rejects(()=>access(c.path));});
test("denied or changed evidence never reaches processor and requests fenced retry",async()=>{for(const denied of [true,false]){const c=setup();c.deps.openAuthorizedEvidence=async()=>denied?null:{async *[Symbol.asyncIterator](){yield Buffer.from("wrong");}};assert.equal((await runVisualServiceOnce(c.deps)).status,"unavailable");assert.equal(c.processed,0);assert.equal(c.committed,0);assert.equal(c.retries,1);}});
test("OFF does not contact storage or queue",async()=>{const c=setup();c.deps.enabled=false;c.deps.rpc=async()=>{throw new Error("unexpected");};assert.equal((await runVisualServiceOnce(c.deps)).status,"off");});
test("revocation before CPU and subprocess failure clean files and never commit",async()=>{
 const c=setup();let reads=0;c.deps.storage.loadSpec=async()=>++reads===1?spec:null;
 assert.equal((await runVisualServiceOnce(c.deps)).status,"unavailable");assert.equal(c.processed,0);assert.equal(c.committed,0);
 const d=setup();let path="";d.deps.process=async(raw)=>{path=(raw as typeof manifest).clips[0]!.filePath;throw new Error("stopped");};
 assert.equal((await runVisualServiceOnce(d.deps)).status,"unavailable");assert.equal(d.committed,0);await assert.rejects(()=>access(path));
});
