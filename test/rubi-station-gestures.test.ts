import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {rubiStationObservation} from "../src/pdv-legal/rubi-station-evidence";
import {periodStationWindows} from "../src/pdv-legal/rubi-period-evidence";
import {planVisitDay} from "../src/lib/visit-day";
import {reviewLocalActions} from "../src/lib/visit-local-actions";

const uuid=(n:number)=>"80000000-0000-4000-8000-"+String(n).padStart(12,"0");
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const now=Date.parse("2026-12-31T16:00:00Z"),start=now-8000,end=now-1000;
const iso=(n:number)=>new Date(n).toISOString();
const scope={scopeDigest:sha("scope"),organizationId:uuid(1),cameraId:uuid(2),secondCameraId:uuid(3),profileId:uuid(4)};
const event={id:uuid(5),organizationId:scope.organizationId,cameraId:scope.cameraId,profileId:scope.profileId,profileVersion:3,
 analysisJobId:uuid(6),startedAt:iso(start),endedAt:iso(end)};
const ingestion={analysisJobId:event.analysisJobId,agentEventId:uuid(7),resultAgentEventId:uuid(7),
 profileRevision:sha("revision"),captureSessionId:uuid(8),startedAt:event.startedAt,endedAt:event.endedAt};
const daySession={...event,chapters:[{eventId:event.id}]};
const zone=uuid(9),access=uuid(10);
const anchors=[1,2,3,5,6].map((n,i)=>({frameId:uuid(20+i),sha256:sha("frame"+i),capturedAt:iso(start+n*1000)}));
const samples=anchors.map((a,i)=>[a.frameId,a.sha256,a.capturedAt,"one_usable_zone_sample",[i===0||i===4?access:zone],i>0]);
function wire(frames:unknown[][]=samples){
 const {organizationId,cameraId,secondCameraId,profileId}=scope;
 const o={version:1,state:"review_only",organizationId,cameraId,secondCameraId,profileId,profileVersion:event.profileVersion,profileRevision:ingestion.profileRevision,
  producerRelease:"synthetic",agentEventId:ingestion.agentEventId,captureSessionId:ingestion.captureSessionId,
  startedAt:anchors[0].capturedAt,endedAt:anchors[4].capturedAt,prospectiveSince:Math.floor(start/1000),
  observationRef:sha(scope.organizationId+scope.cameraId+ingestion.profileRevision+ingestion.agentEventId),samples:frames,
  reviewCounts:{samples:5,person_frames:5,near:0,concurrent:0,inward:0,outward:0},reviewSpans:[],
  civil:"pending_independent_clock",secondAngle:"pending",sessionLink:"pending_authenticated_ingestion",
  quantity:"pending_independent_review",fiscal:"pending_independent_link",sourceRelease:false};
 return JSON.stringify({...o,sourceRevision:sha("rubi-native-observation-v1\0"+JSON.stringify(o))});
}
function cue(returned=false){
 const id="market-product-"+anchors[1].frameId,tag=returned?"market_merchandise_return_review":"market_merchandise_removal_review";
 const kind=returned?"object_moved":"object_removed",confidence=.91;
 const relation={subjectType:"person",subjectTrackId:"actor",objectType:"object",objectTrackId:id,zoneIds:[zone],confidence};
 return {eventId:ingestion.agentEventId,profileRevision:ingestion.profileRevision,anchors,resolution:"qwen",reason:"qwen_supported_candidate",
  frozen:{mode:"shadow",fallback:"market_selective" as string|null,profileId:scope.profileId,profileVersion:event.profileVersion,
   profileRevision:ingestion.profileRevision,cameraId:scope.cameraId,monitoringGoals:["Prevenção de perdas — trajetória de clientes"],
   zones:[{id:zone,type:"general",personRoleHint:"customer"},{id:access,type:"entry"}]},
  metrics:{durationMs:end-start,qwen:"completed",qwenCalls:1,coverage:{frames:5,sampledMs:5000,gaps:[] as string[]}},
  canonical:{primaryEventType:kind,tags:[tag],requiresReview:true,reviewReasons:["market_local_merchandise_candidate"],
   people:[{localTrackId:"actor",confidence}],objects:[{localTrackId:id,confidence,state:returned?"moved":"removed",zoneIds:[zone],label:"garrafa de produto"}],
   observations:[{type:kind,offsetSeconds:5,confidence,zoneIds:[zone]}],
   entityRelations:[...(returned?[{...relation,relationType:"carries",offsetSeconds:2}]:[]),
    {...relation,relationType:returned?"places":"removes",offsetSeconds:5}]}};
}
const read=(source:unknown,raw=wire())=>rubiStationObservation(raw,scope,event,ingestion,source,now);
test("native remove and return use the exact product sequence among access anchors and release no identity or count",()=>{
 for(const returned of [false,true]){
  const kind=returned?"return":"remove";
  const obs=read(cue(returned));assert.ok(obs);
  assert.deepEqual(obs,{eventId:event.id,startedAt:anchors[0].capturedAt,endedAt:anchors[4].capturedAt,
   sampleCount:5,usableSamples:5,stationWindow:{kind,fromMs:start+2000,toMs:start+5001}});
  assert.deepEqual(periodStationWindows(daySession,[obs,obs]),[{eventId:event.id,kind,fromMs:start+2000,lastMs:start+5000}]);
  assert.deepEqual(periodStationWindows({...daySession,chapters:[{eventId:uuid(55)}]},[obs]),[]);
 }
});
test("an unqualified receipt, substituted feed, ambiguous action or bad track cannot create a product cue",()=>{
 const changes:Array<(d:ReturnType<typeof cue>)=>void>=[
  d=>d.frozen.fallback=null,d=>d.frozen.profileRevision=sha("wrong"),d=>d.frozen.zones[0].type="ignore",
  d=>d.frozen.cameraId=scope.secondCameraId,d=>d.frozen.profileVersion++,d=>d.frozen.monitoringGoals=[],
  d=>d.metrics.coverage.frames++,d=>d.metrics.coverage.gaps.push("capture_gap"),d=>d.metrics.qwen="inconclusive",
  d=>d.canonical.tags.push("market_concealment_candidate"),d=>d.canonical.objects[0].label="celular",
  d=>d.canonical.people[0].confidence=.7,d=>d.canonical.entityRelations.shift(),
  d=>d.canonical.observations[0].zoneIds=[access],d=>d.canonical.observations[0].offsetSeconds=4,
  d=>d.canonical.entityRelations[0].subjectTrackId="other",d=>d.canonical.reviewReasons=[],
  d=>d.anchors[2].capturedAt=d.anchors[2].capturedAt.replace(".000Z",".000001Z"),
  d=>d.anchors[2].sha256=sha("substituted"),d=>d.anchors[0].frameId=uuid(39),
 ];
 const baseline=read(null);assert.ok(baseline);
 for(const change of changes){const d=structuredClone(cue(true));change(d);assert.deepEqual(read(d),baseline,String(change));}
 for(const [position,field,value] of [[2,5,false],[2,4,[access]],[3,4,[access]]] as const){
  const copy=structuredClone(samples);copy[position][field]=value===false?false:[...value];
  assert.equal(read(cue(),wire(copy))?.stationWindow,undefined);
 }
 assert.equal(rubiStationObservation(wire(),scope,event,{...ingestion,captureSessionId:uuid(21)},cue(),now),null);
});
test("a detector hint never grants verified provenance to the comparison path",()=>{
 const fromMs=Date.parse("2026-12-31T00:00:00Z"),toMs=fromMs+86400000;
 const location={organizationId:scope.organizationId,siteId:uuid(11)};
 const fiscal={moduleId:uuid(12),terminalId:"1",provider:"onii",branchCode:"branch"};
 const entrance={cameraId:scope.cameraId,agentId:uuid(13),profileRevision:ingestion.profileRevision};
 const checkout={cameraId:scope.secondCameraId,agentId:uuid(14),profileRevision:sha("checkout")};
 const grant={...location,bindingRevision:"g",authorized:true,allowedFromMs:fromMs,allowedUntilMs:toMs+1};
 const day=planVisitDay({...location,...fiscal,mode:"compare",revision:"g",timeZone:"UTC",
  validFromMs:fromMs,validUntilMs:toMs+1,entrance,checkout},[
  {...grant,...entrance,role:"entrance",fiscal:null},{...grant,...checkout,role:"checkout",fiscal},
 ],{fromMs,toMs},"local",toMs);
 assert.equal(day.mode,"compare");
 const spans=[{fromMs:start,toMs:end,verified:true,clockConsistent:true}];
 const video={entrance:{...entrance,scope:day.plan.scope,role:"entrance",spans},checkout:{...checkout,scope:day.plan.scope,role:"checkout",spans}} as const;
 const source={...video.entrance,video,fromMs:start,toMs:end,eventId:ingestion.agentEventId,ordinaryResult:cue()};
 assert.deepEqual(reviewLocalActions(day,{...source,provenance:"station_metadata"}),{state:"hold",reason:"unqualified_source"});
 assert.equal(reviewLocalActions(day,{...source,provenance:"local_verified"}).state,"review_only");
});
