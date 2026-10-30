import test from "node:test";
import assert from "node:assert/strict";
import {enqueueAuthorizedVisualCandidate} from "../src/pdv-legal/visual-producer";
const id="00000000-0000-4000-8000-000000000001";
const clip={assetId:id,filePath:"/private/a.mp4",sha256:"a".repeat(64),clipStartedAt:"2026-10-27T12:00:00Z"};
const manifest={version:1,organizationId:id,sessionId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"ABC",authorizationReference:"ref",startedAt:"2026-10-27T12:00:00Z",endedAt:"2026-10-27T12:00:01Z",deadline:"2026-10-27T14:00:00Z",clockOffsetSeconds:0,clockUncertaintyMs:0,unitsComparable:false,sessionWindowComplete:false,sessions:[{id,startedAt:"2026-10-27T12:00:00Z",endedAt:"2026-10-27T12:00:01Z"}],zone:[{x:0,y:0},{x:1,y:0},{x:1,y:1}],direction:"left-to-right",clips:[clip],sales:[]};
const verified=[{assetId:id,sha256:clip.sha256,clipStartedAt:clip.clipStartedAt}];

const now=Date.parse("2026-10-27T13:00:00Z");
const candidate={revision:1,manifest,calibration:{source:"measured",measuredAt:"2026-10-27T12:00:00Z",clockOffsetSeconds:0,uncertaintyMs:0},clipTimings:verified.map(v=>({...v,source:"observed_calibrated_pts"}))};
function context(value:unknown=candidate){let calls=0;let last:Record<string,unknown>|null=null;return {get calls(){return calls;},get last(){return last;},deps:{enabled:true,organizationId:id,now:()=>now,discoverAuthorized:async()=>value,rpc:async(_name:string,args:Record<string,unknown>)=>{calls++;last=args;return {data:id,error:null};}}};}
test("produtor enfileira spec sem caminhos e preserva revisão autoritativa",async()=>{
 const c=context();const results=await Promise.all([enqueueAuthorizedVisualCandidate(c.deps),enqueueAuthorizedVisualCandidate(c.deps)]);
 assert.ok(results.every(r=>r.status==="queued"&&r.jobId===id));assert.equal(c.calls,2);
 assert.equal(c.last?.p_revision,1);assert.doesNotMatch(JSON.stringify(c.last?.p_spec),/filePath|deadline|private/);
});
test("timestamps solicitados e calibração ausente/desatualizada nunca chamam fila",async()=>{
 const values=[{...candidate,clipTimings:verified.map(v=>({...v,source:"requested"}))},{...candidate,calibration:null},{...candidate,calibration:{...candidate.calibration,measuredAt:"2026-10-25T12:00:00Z"}},{...candidate,calibration:{...candidate.calibration,uncertaintyMs:1001}},{...candidate,manifest:{...manifest,clockOffsetSeconds:5}}];
 for(const value of values){const c=context(value);assert.equal((await enqueueAuthorizedVisualCandidate(c.deps)).status,"not_ready");assert.equal(c.calls,0);}
});
test("desligado não descobre nem enfileira e outra organização não passa",async()=>{
 const c=context();c.deps.enabled=false;c.deps.discoverAuthorized=async()=>{throw new Error("must not call");};assert.equal((await enqueueAuthorizedVisualCandidate(c.deps)).status,"off");
 const foreign=context({...candidate,manifest:{...manifest,organizationId:"00000000-0000-4000-8000-000000000009"}});assert.equal((await enqueueAuthorizedVisualCandidate(foreign.deps)).status,"not_ready");assert.equal(foreign.calls,0);
});
