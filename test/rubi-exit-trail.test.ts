import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {rubiDoorAnchor,rubiExitTrail} from "../src/pdv-legal/rubi-exit-trail";
import {adjacentReview,reviewSegment,reviewSequences} from "../src/pdv-legal/rubi-product-continuity";
import {productReading,doorProductContext,hasDistinctFrames,productContext,sameProductAnchor} from "../src/pdv-legal/rubi-product-review";
import {rubiStationObservation} from "../src/pdv-legal/rubi-station-evidence";

const uuid=(n:number)=>"80000000-0000-4000-8000-"+String(n).padStart(12,"0");
const hash=(v:string)=>createHash("sha256").update(v).digest("hex");
const ms=(k:number)=>Date.parse("2026-12-31T15:00:00Z")+k*1000;
const iso=(k:number)=>new Date(ms(k)).toISOString();
const aisle=uuid(11),door=uuid(12);
const scope={scopeDigest:hash("scope"),organizationId:uuid(1),cameraId:uuid(2),secondCameraId:uuid(3),profileId:uuid(4)};
const event={id:uuid(5),organizationId:scope.organizationId,cameraId:scope.cameraId,profileId:scope.profileId,
 profileVersion:6,analysisJobId:uuid(6),startedAt:iso(0),endedAt:iso(10)};
const ingestion={agentEventId:uuid(7),resultAgentEventId:uuid(7),captureSessionId:uuid(8),profileRevision:hash("profile"),
 analysisJobId:event.analysisJobId,startedAt:event.startedAt,endedAt:event.endedAt};
const frozen={cameraId:scope.cameraId,profileId:scope.profileId,profileVersion:event.profileVersion,profileRevision:ingestion.profileRevision,
 monitoringGoals:["Prevenção de perdas — trajetória de clientes"],zones:[
  {id:aisle,type:"general",personRoleHint:"shared",polygon:[{x:.4,y:.3},{x:.6,y:.3},{x:.9,y:1},{x:.1,y:1}]},
  {id:door,type:"entry",personRoleHint:"none",polygon:[{x:.4,y:.1},{x:.6,y:.1},{x:.6,y:.3},{x:.4,y:.3}]},
 ]};
function anchor(n:number){
 return {agentEventId:ingestion.agentEventId,captureSessionId:ingestion.captureSessionId,profileRevision:ingestion.profileRevision,
  frameId:uuid(30+n),frameDigest:hash("detector"+n),capturedAt:iso(n)};
}
function product(n:number,counts:(number|null)[]=[2,2,2]){
 const view=(name:string,values:(number|null)[])=>values.map((units,k)=>({
  at:iso(n-1+k),units,confidence:.9,digest:hash(name+n+"-"+k),
 }));
 return {version:1,anchor:anchor(n),frames:{general:view("general",counts),checkout:view("checkout",[7,7,7])}};
}
const first=JSON.stringify(product(4)),second=JSON.stringify(product(8,[1,1,null]));
function detector(){
 return {version:1,state:"review_only",organizationId:scope.organizationId,cameraId:scope.cameraId,
  secondCameraId:scope.secondCameraId,profileId:scope.profileId,profileVersion:6,profileRevision:ingestion.profileRevision,
  producerRelease:"synthetic",agentEventId:ingestion.agentEventId,captureSessionId:ingestion.captureSessionId,
  startedAt:iso(0),endedAt:iso(10),prospectiveSince:ms(-1)/1000,
  observationRef:hash(scope.organizationId+scope.cameraId+ingestion.profileRevision+ingestion.agentEventId),
  samples:Array.from({length:11},(_,n)=>[anchor(n).frameId,anchor(n).frameDigest,iso(n),"one_usable_zone_sample",[n<7?aisle:door],n>0]),
  reviewCounts:{samples:11,person_frames:11,near:4,concurrent:0,inward:0,outward:1},reviewSpans:[[ms(5)/1000,ms(12)/1000]],
  civil:"pending_independent_clock",secondAngle:"pending",sessionLink:"pending_authenticated_ingestion",
  quantity:"pending_independent_review",fiscal:"pending_independent_link",sourceRelease:false};
}
function bound(d=detector()){
 const raw=JSON.stringify({...d,sourceRevision:hash("rubi-native-observation-v1\0"+JSON.stringify(d))});
 const ctx=productContext(raw,scope,event,ingestion,uuid(9),ms(20));
 const obs=rubiStationObservation(raw,scope,event,ingestion,null,ms(20));
 assert.ok(ctx&&obs);
 return {ctx:{...ctx,eventId:event.id},obs};
}
test("one continuous approach binds the precise second anchor and reports only units visible at the threshold",()=>{
 const {ctx,obs}=bound();
 const removal={...obs,stationWindow:{kind:"remove" as const,fromMs:ms(0),toMs:ms(2)+1}};
 const trail={fromMs:ms(0),doorFromMs:ms(7),lastMs:ms(10),removalAtMs:ms(2),handsAtMs:ms(4),doorHands:1};
 assert.deepEqual(rubiDoorAnchor(ctx,frozen,first),anchor(8));
 assert.deepEqual(rubiExitTrail(ctx,frozen,removal,first,second),trail);
 assert.deepEqual(rubiExitTrail(ctx,frozen,removal,first),{...trail,doorHands:null});
 assert.deepEqual(rubiExitTrail(ctx,frozen,removal),{...trail,doorHands:null,handsAtMs:null});
 assert.equal(rubiExitTrail(ctx,frozen,obs),null);
 assert.equal(rubiExitTrail(ctx,frozen,{...obs,stationWindow:{...removal.stationWindow,kind:"return"}}),null);
 assert.equal(rubiExitTrail(ctx,frozen,{...obs,eventId:uuid(200)},first,second),null);
 assert.equal(rubiExitTrail(ctx,frozen,obs,first,second)?.removalAtMs,null);
});
test("no reprobe when the first anchor is already at the door, no transfer of a previous or checkout count",()=>{
 const {ctx,obs}=bound();
 assert.equal(rubiDoorAnchor(ctx,frozen,second),null);
 assert.equal(rubiExitTrail(ctx,frozen,obs,second)?.doorHands,1);
 const counter=JSON.stringify(product(4,[null,null,null]));
 assert.equal(rubiDoorAnchor(ctx,frozen,counter),null);
 assert.equal(rubiExitTrail(ctx,frozen,obs,counter,second),null);
 const boundary=JSON.stringify(product(7,[3,3,null]));
 assert.equal(rubiExitTrail(ctx,frozen,obs,boundary),null);
 assert.equal(rubiExitTrail(ctx,frozen,obs,first,JSON.stringify(product(9)))?.doorHands,null);
 const replay=product(8);
 replay.frames.general[0].digest=product(4).frames.general[1].digest;
 assert.equal(rubiExitTrail(ctx,frozen,obs,first,JSON.stringify(replay))?.doorHands,null);
 const other=product(8);other.anchor.captureSessionId=uuid(100);
 assert.equal(rubiExitTrail(ctx,frozen,obs,first,JSON.stringify(other))?.doorHands,null);
 const low=product(8,[2,null,1]);
 assert.equal(rubiExitTrail(ctx,frozen,obs,first,JSON.stringify(low))?.doorHands,null);
});
test("a group, track break, reversed movement, repeated frame or unsupported direction blocks both probe and trail",()=>{
 const edits:Array<(d:ReturnType<typeof detector>)=>void>=[
  d=>d.reviewCounts.outward=0,d=>d.reviewCounts.outward=2,d=>d.reviewCounts.concurrent=1,
  d=>d.samples[6][5]=false,d=>d.samples[8][1]=d.samples[1][1],d=>d.samples[9][4]=[aisle],
  d=>d.samples[5][4]=[door],d=>d.samples[6][4]=[uuid(111)],d=>d.reviewCounts.near=1,
  d=>d.reviewSpans=[[ms(1)/1000,ms(5)/1000]],d=>d.reviewCounts.person_frames=10,
  d=>{d.samples[5][2]=iso(4.2);d.samples[6][2]=iso(4.5);},
  d=>{d.samples[5][3]="uncertain";d.samples[5][4]=[];d.samples[5][5]=false;d.samples[6][5]=false;},
 ];
 for(const edit of edits){
  const d=detector();edit(d);
  const {ctx,obs}=bound(d);
  assert.equal(rubiDoorAnchor(ctx,frozen,first),null,String(edit));
  assert.equal(rubiExitTrail(ctx,frozen,obs,first,second),null,String(edit));
 }
});
test("no inference from an unrelated, stale or disjoint profile, even with a valid native sample",()=>{
 const {ctx,obs}=bound();
 const stale=structuredClone(frozen);stale.zones[0].polygon[1].y=.35;
 for(const f of [null,stale,{...frozen,profileVersion:5},{...frozen,cameraId:scope.secondCameraId},
  {...frozen,profileRevision:hash("other")},{...frozen,monitoringGoals:[]},{...frozen,profileId:uuid(22)}]){
  assert.equal(rubiDoorAnchor(ctx,f,first),null);
  assert.equal(rubiExitTrail(ctx,f,obs,first,second),null);
 }
});

test("the door write has an isolated key, exact anchor and twelve independent images",()=>{
 const {ctx}=bound();
 const follow=doorProductContext(ctx,first);
 assert.notEqual(follow.key,ctx.key);
 assert.notEqual(follow.key,doorProductContext(ctx,second).key);
 assert.equal(hasDistinctFrames(first,second),true);
 const altered=product(8);
 altered.frames.checkout[0].digest=product(4).frames.general[1].digest;
 assert.equal(hasDistinctFrames(first,JSON.stringify(altered)),false);
 assert.equal(hasDistinctFrames(first,first),false);
 assert.equal(sameProductAnchor(anchor(8),{...anchor(8),capturedAt:iso(7)}),false);
 assert.equal(sameProductAnchor(anchor(8),anchor(8)),true);
});

function splitAt(k:number){
 const parent={id:uuid(9),lookup:hash("look"),revision:hash("revision"),fromMs:ms(k-180),toMs:ms(k+360)};
 return [1,2,3].map(n=>reviewSegment(parent,n));
}
function across(){
 const {ctx,obs}=bound();
 const stationWindow={kind:"remove" as const,fromMs:ms(0),toMs:ms(2)+1};
 const r=productReading(first,ctx),door=productReading(second,ctx);
 const trail=rubiExitTrail(ctx,frozen,{...obs,stationWindow},first,second);
 assert.ok(r&&door&&trail);
 const row={...obs,stationWindow,product:r.sample,trail};
 return {row,r,door};
}
test("one gesture, two independent views and one approach across adjacent canonical parts",()=>{
 const {row,r,door}=across(),[a,b,c]=splitAt(6);
 const out=reviewSequences([row],new Map([[row.eventId,[r,door]]]),ms(-3),ms(30));
 assert.equal(out.length,1);
 assert.deepEqual(out[0].sequence,{fromMs:ms(0),lastMs:ms(10),reason:"approach"});
 assert.equal(adjacentReview(a,out[0].sequence),2);
 assert.equal(adjacentReview(b,out[0].sequence),1);
 assert.equal(adjacentReview(c,out[0].sequence),null);
 assert.deepEqual([out[0].product?.hands,out[0].product?.counter,out[0].trail?.doorHands],[2,7,1]);
 assert.doesNotMatch(JSON.stringify(out),/digest|frameId|exitUnits|receipt/i);
});
test("half-open seam and no jumping an intervening part",()=>{
 const [a,b,c]=splitAt(5);
 const span={fromMs:ms(3),lastMs:ms(5),reason:"noApproach" as const};
 assert.equal(adjacentReview(a,span),2);
 assert.equal(adjacentReview(b,span),1);
 assert.equal(adjacentReview(a,{...span,lastMs:ms(5)-1}),null);
 assert.equal(adjacentReview(b,{...span,fromMs:ms(5)}),null);
 for(const s of [a,b,c,undefined])assert.equal(adjacentReview(s,{...span,lastMs:ms(185)}),null);
});
test("a return, missing route or anchor mismatch cannot extend the product reading to the door",()=>{
 const {row,r}=across(),[a]=splitAt(6);
 const read=(o:Parameters<typeof reviewSequences>[0][number])=>
  reviewSequences([o],new Map([[o.eventId,[r]]]),ms(0),ms(15))[0].sequence;
 const returned=read({...row,stationWindow:{...row.stationWindow,kind:"return"}});
 assert.equal(returned?.reason,"return");
 assert.equal(adjacentReview(a,returned),null);
 assert.equal(read({...row,trail:undefined})?.reason,"noApproach");
 assert.equal(read({...row,trail:{...row.trail,handsAtMs:ms(3)}})?.reason,"noApproach");
 assert.equal(read({...row,product:{...r.sample}}),undefined);
});
test("null units, single common position and repeated image within a series fail closed",()=>{
 const {ctx,obs}=bound();
 for(const unclear of [true,false]){
  const raw=product(4,unclear?[null,null,null]:[2,2,null]);
  raw.frames.checkout[0].confidence=.79;
  const r=productReading(JSON.stringify(raw),ctx);
  assert.ok(r);
  const o=reviewSequences([{...obs,product:r.sample}],new Map([[obs.eventId,[r]]]),ms(0),ms(11))[0];
  assert.equal(o.sequence?.reason,unclear?"unsupported":"unpaired");
  raw.frames.checkout[0].digest=raw.frames.general[2].digest;
  assert.equal(productReading(JSON.stringify(raw),ctx),null);
 }
});
test("overlapping events or shared primary/door images never produce a bridge",()=>{
 const {row,r,door}=across(),[a]=splitAt(4);
 for(const which of ["primary","door","overlap"]){
  const other={...row,eventId:uuid(777)};
  const otherReading=structuredClone(r);
  for(const f of [...otherReading.frames.general,...otherReading.frames.checkout])f.digest=hash("new"+f.digest);
  if(which!=="overlap")otherReading.frames.general[0].digest=(which==="primary"?r:door).frames.checkout[2].digest;
  other.product=otherReading.sample;
  const out=reviewSequences([row,other],new Map([[row.eventId,[r,door]],[other.eventId,[otherReading]]]),ms(0),ms(12));
  for(const o of out){
   assert.equal(o.sequence?.reason,which==="overlap"?"overlap":"repeat");
   assert.equal(adjacentReview(a,o.sequence),null);
  }
 }
});
test("the last frame at the end of the session is not another part",()=>{
 const {row,r}=across(),m=new Map([[row.eventId,[r]]]);
 assert.equal(reviewSequences([row],m,ms(0),ms(5))[0].sequence,undefined);
 assert.equal(reviewSequences([row],m,ms(0),ms(10))[0].sequence?.reason,"noApproach");
 assert.equal(reviewSequences([row],m,ms(3)+1,ms(20))[0].sequence,undefined);
});
