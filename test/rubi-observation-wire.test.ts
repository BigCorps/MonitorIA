import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {parseRubiObservation,persistRubiObservation,observationAck,observationEventBounds,sameObservationEventBounds} from "../src/pdv-legal/rubi-observation-wire";
const uuid=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const now=Date.parse("2026-12-30T20:00:00Z"),from=now-4000,to=now-1000;
const seen=new AbortController().signal;
const iso=(n:number)=>new Date(n).toISOString();
function wire(overrides:Record<string,unknown>={}){
 const organizationId=uuid(1),cameraId=uuid(2),profileRevision="a".repeat(64),agentEventId=uuid(3);
 const d:Record<string,unknown>={version:1,state:"review_only",organizationId,cameraId,secondCameraId:uuid(4),profileId:uuid(5),profileVersion:6,profileRevision,producerRelease:"ordinary-test",agentEventId,captureSessionId:uuid(6),startedAt:iso(from),endedAt:iso(to),prospectiveSince:Math.floor(from/1000)-1,observationRef:sha(organizationId+cameraId+profileRevision+agentEventId),samples:[["f1","b".repeat(64),iso(from),"one_usable_zone_sample",[uuid(7)],false],["f2","c".repeat(64),iso(to),"uncertain",[],false]],reviewCounts:{samples:2,person_frames:1,near:1,concurrent:0,inward:0,outward:0},reviewSpans:[[from/1000,to/1000]],civil:"pending_independent_clock",secondAngle:"pending",sessionLink:"pending_authenticated_ingestion",quantity:"pending_independent_review",fiscal:"pending_independent_link",sourceRelease:false,...overrides};
 const enc=(v:Record<string,unknown>)=>JSON.stringify(Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)));
 const n=enc(d);return enc({...d,sourceRevision:sha("rubi-native-observation-v1\0"+n)});
}
test("accepts prospectively bound exact immutable wire",()=>{const p=parseRubiObservation(wire(),now);assert.ok(p);assert.equal(p.organizationId,uuid(1));assert.equal(observationAck(p).sourceRelease,false);});
test("rejects mutated, duplicate, unverified-as-verified and wrong references",()=>{
 const raw=wire();assert.equal(parseRubiObservation(raw.replace('"state":"review_only"','"state":"verified_visit"'),now),null);assert.equal(parseRubiObservation(wire({sourceRelease:true}),now),null);assert.equal(parseRubiObservation(wire({observationRef:'d'.repeat(64)}),now),null);assert.equal(parseRubiObservation(raw.replace('"state":"review_only"','"state":"review_only","state":"review_only"'),now),null);
});
test("rejects retroactive, out-of-order, uncertain tracking and unknown fields",()=>{
 assert.equal(parseRubiObservation(wire({prospectiveSince:Math.floor(from/1000)+1}),now),null);
 assert.equal(parseRubiObservation(wire({extra:"not permitted"}),now),null);
 const d=JSON.parse(wire());d.samples[1][5]=true;assert.equal(parseRubiObservation(wire({samples:d.samples}),now),null);
 d.samples[1][2]=iso(from);assert.equal(parseRubiObservation(wire({samples:d.samples}),now),null);
});
test("durable read-back required, duplicate is idempotent, conflict refuses",async()=>{
 const raw=wire(),p=parseRubiObservation(raw,now)!;let body:string|null=null,puts=0;
 const store={read:async()=>body===null?null:{body},cas:async(_k:string,_prev:null,b:string)=>{puts++;body=b;return true;}};
 const sc='d'.repeat(64);assert.deepEqual(await persistRubiObservation(raw,p,sc,store,async()=>true,seen),observationAck(p));
 assert.equal(puts,1);assert.deepEqual(await persistRubiObservation(raw,p,sc,store,async()=>true,seen),observationAck(p));assert.equal(puts,1);
 body='conflict';assert.equal(await persistRubiObservation(raw,p,sc,store,async()=>true,seen),null);assert.equal(puts,1);
});
test("revocation and uncertain storage never issue ACK",async()=>{
 const raw=wire(),p=parseRubiObservation(raw,now)!;let writes=0;
 const store={read:async()=>null,cas:async()=>{writes++;return true;}};
 assert.equal(await persistRubiObservation(raw,p,'e'.repeat(64),store,async()=>false,seen),null);assert.equal(writes,0);
 assert.equal(await persistRubiObservation(raw,p,'e'.repeat(64),store,async()=>true,seen),null);assert.equal(writes,1);
 let checks=0;assert.equal(await persistRubiObservation(raw,p,'e'.repeat(64),{...store,read:async()=>({body:raw})},async()=>++checks===1,seen),null);
});

test("accepts exact bounds and bounded inset real observations without changing their times",()=>{
 const start=1798730182980,end=start+124000,p={startMs:start+42,endMs:end-1495},gate=start-60000;
 const bounds=observationEventBounds(p,iso(start),iso(end),gate,end+10000);
 assert.deepEqual(bounds,{startMs:start,endMs:end});
 assert.deepEqual(p,{startMs:start+42,endMs:end-1495});
 assert.deepEqual(observationEventBounds({startMs:start,endMs:end},iso(start),iso(end),gate,end+10000),bounds);
 assert.deepEqual(observationEventBounds({startMs:start+2000,endMs:end-2000},iso(start),iso(end),gate,end+10000),bounds);
 assert.equal(sameObservationEventBounds(bounds!,iso(start),iso(end)),true);
 assert.equal(sameObservationEventBounds(bounds!,iso(start+1),iso(end)),false);
});
test("rejects outer frames, excessive edge gap, reversed and malformed ranges",()=>{
 const start=now-12000,end=now-1000,gate=start-60000;
 for(const p of [
  {startMs:start-1,endMs:end},{startMs:start,endMs:end+1},
  {startMs:start+2001,endMs:end},{startMs:start,endMs:end-2001},
  {startMs:end,endMs:start},{startMs:NaN,endMs:end}
 ])assert.equal(observationEventBounds(p,iso(start),iso(end),gate,now),null);
 assert.equal(observationEventBounds({startMs:start,endMs:end},null,iso(end),gate,now),null);
 assert.equal(observationEventBounds({startMs:start,endMs:end},iso(start),null,gate,now),null);
});
test("requires original event to be inside admission and not future, and canonical event to agree",()=>{
 const start=now-12000,end=now-1000,p={startMs:start+1000,endMs:end-1000};
 assert.equal(observationEventBounds(p,iso(start),iso(end),start+1,now),null);
 assert.equal(observationEventBounds(p,iso(start),iso(now+1),start-10000,now),null);
 const b=observationEventBounds(p,iso(start),iso(end),start-1,now)!;
 assert.equal(sameObservationEventBounds(b,iso(start),iso(end-1)),false);
 assert.equal(sameObservationEventBounds(b,iso(start),null),false);
});


import {reviewObservationKey,reviewObservation,type ReviewScope,type ReviewEvent,type ReviewIngestion} from "../src/pdv-legal/rubi-observation-review";
const reviewScope:ReviewScope={scopeDigest:"d".repeat(64),organizationId:uuid(1),cameraId:uuid(2),secondCameraId:uuid(4),profileId:uuid(5)};
const reviewEvent:ReviewEvent={id:uuid(10),organizationId:uuid(1),cameraId:uuid(2),profileId:uuid(5),profileVersion:6,analysisJobId:uuid(11),startedAt:iso(from-1000),endedAt:iso(to+999)};
const reviewIngestion:ReviewIngestion={analysisJobId:uuid(11),agentEventId:uuid(3),captureSessionId:uuid(6),profileRevision:"a".repeat(64),resultAgentEventId:uuid(3),startedAt:reviewEvent.startedAt,endedAt:reviewEvent.endedAt};
test("period review resolves exact existing immutable record and exposes only sample coverage",()=>{
 const raw=wire(),p=parseRubiObservation(raw,now)!;
 assert.equal(reviewObservationKey(reviewScope,reviewEvent,reviewIngestion),"visitas/observacoes/v1/"+reviewScope.scopeDigest+"/"+p.observationRef+".json");
 assert.deepEqual(reviewObservation(raw,reviewScope,reviewEvent,reviewIngestion,now),{eventId:uuid(10),startedAt:iso(from),endedAt:iso(to),sampleCount:2,usableSamples:1});
});
test("period review cannot link by proximity, foreign scope, or another canonical job",()=>{
 for(const bad of [{...reviewEvent,organizationId:uuid(99)},{...reviewEvent,cameraId:uuid(99)},{...reviewEvent,profileId:uuid(99)},{...reviewEvent,analysisJobId:uuid(99)},{...reviewEvent,startedAt:iso(from-999)}]){
  assert.equal(reviewObservationKey(reviewScope,bad,reviewIngestion),null);
  assert.equal(reviewObservation(wire(),reviewScope,bad,reviewIngestion,now),null);
 }
 for(const bad of [{...reviewIngestion,agentEventId:uuid(99)},{...reviewIngestion,resultAgentEventId:uuid(99)},{...reviewIngestion,captureSessionId:uuid(99)},{...reviewIngestion,profileRevision:"b".repeat(64)}]){
  assert.equal(reviewObservation(wire(),reviewScope,reviewEvent,bad,now),null);
 }
 assert.equal(reviewObservation(wire(),{...reviewScope,secondCameraId:uuid(99)},reviewEvent,reviewIngestion,now),null);
 assert.equal(reviewObservation(wire(),reviewScope,{...reviewEvent,profileVersion:7},reviewIngestion,now),null);
});
test("period review rejects stale, out-of-bounds and tampered evidence",()=>{
 const tooWide={...reviewEvent,startedAt:iso(from-2001)};
 assert.equal(reviewObservation(wire(),reviewScope,tooWide,{...reviewIngestion,startedAt:tooWide.startedAt},now),null);
 const outside={...reviewEvent,endedAt:iso(to-1)};
 assert.equal(reviewObservation(wire(),reviewScope,outside,{...reviewIngestion,endedAt:outside.endedAt},now),null);
 assert.equal(reviewObservation(wire(),reviewScope,reviewEvent,reviewIngestion,now+8*86400000),null);
 assert.equal(reviewObservation(wire().replace('"sourceRelease":false','"sourceRelease":true'),reviewScope,reviewEvent,reviewIngestion,now),null);
});


import {rubiStationObservation} from "../src/pdv-legal/rubi-station-evidence";
function stationCase(){
 const anchors=[0,1000,3000].map((delta,index)=>({frameId:uuid(40+index),sha256:sha("frame"+index),capturedAt:iso(from+delta)}));
 const samples=anchors.map(({frameId,sha256,capturedAt},index)=>[frameId,sha256,capturedAt,"one_usable_zone_sample",[uuid(7)],index>0]);
 const raw=wire({samples,reviewCounts:{samples:3,person_frames:3,near:0,concurrent:0,inward:0,outward:0}});
 const source={eventId:reviewIngestion.agentEventId,profileRevision:reviewIngestion.profileRevision,
  resolution:"local",reason:"market_review_pending",anchors,metrics:{durationMs:4999,qwen:"inconclusive",qwenCalls:1,coverage:{frames:3,sampledMs:3000,gaps:[]}}};
 return {raw,source,anchors};
}
test("station marker requires the same detector sequence and returns no item, action or cross-camera claim",()=>{
 const {raw,source}=stationCase();
 const baseline=reviewObservation(raw,reviewScope,reviewEvent,reviewIngestion,now);
 assert.ok(baseline);
 assert.deepEqual(rubiStationObservation(raw,reviewScope,reviewEvent,reviewIngestion,source,now),
  {...baseline,stationWindow:{fromMs:from,toMs:to+1}});
 assert.equal(rubiStationObservation(raw,reviewScope,reviewEvent,{...reviewIngestion,captureSessionId:uuid(20)},source,now),null);
});
test("station metadata conflicts or mixed access anchors remove only the optional marker",()=>{
 const {raw,source,anchors}=stationCase();
 const baseline=reviewObservation(raw,reviewScope,reviewEvent,reviewIngestion,now);
 const edits=[{eventId:uuid(89)},{profileRevision:"b".repeat(64)},{anchors:[...anchors,anchors[0]]},
  ...[{frameId:uuid(90)},{sha256:sha("other")},{capturedAt:iso(from+1001)}].map(edit=>({anchors:[anchors[0],{...anchors[1],...edit},anchors[2]]})),
  {reason:"qwen_supported_candidate"},{metrics:{...source.metrics,qwenCalls:0}},
  {metrics:{...source.metrics,coverage:{...source.metrics.coverage,frames:4}}},
  {metrics:{...source.metrics,coverage:{...source.metrics.coverage,gaps:["missing"]}}}];
 for(const edit of edits)assert.deepEqual(rubiStationObservation(raw,reviewScope,reviewEvent,reviewIngestion,{...source,...edit},now),baseline);
});
test("door search margins stay inside native evidence even without a pending Qwen result",()=>{
 const counts={samples:2,person_frames:2,near:2,concurrent:1,inward:0,outward:0};
 const read=(spans:number[][],near=2)=>rubiStationObservation(wire({reviewCounts:{...counts,near},reviewSpans:spans}),
  reviewScope,reviewEvent,reviewIngestion,null,now);
 const spans=[[from/1000-2,to/1000+3]];
 const observation=read(spans);
 assert.ok(observation);
 assert.deepEqual(observation.doorWindows,[{fromMs:from,toMs:to+1}]);
 assert.deepEqual(Object.keys(observation).sort(),["doorWindows","endedAt","eventId","sampleCount","startedAt","usableSamples"]);
 for(const wrong of [[[from/1000-3,to/1000]],[[from/1000+.5,to/1000-.5]],spans.concat(spans)])
  assert.equal(read(wrong)?.doorWindows,undefined);
 assert.equal(read(spans,0)?.doorWindows,undefined);
});
