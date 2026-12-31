import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {productContext,productSample,productRequest,persistProduct} from "../src/pdv-legal/rubi-product-review";

const uuid=(n:number)=>"70000000-0000-4000-8000-"+String(n).padStart(12,"0");
const hash=(v:string)=>createHash("sha256").update(v).digest("hex");
const t=Date.parse("2026-12-31T18:00:00.100Z");
const time=(k:number)=>new Date(t+1000*k).toISOString();
const scope={scopeDigest:hash("s"),organizationId:uuid(1),cameraId:uuid(2),secondCameraId:uuid(3),profileId:uuid(4)};
const event={id:uuid(5),organizationId:scope.organizationId,cameraId:scope.cameraId,profileId:scope.profileId,
 profileVersion:6,analysisJobId:uuid(6),startedAt:time(-2),endedAt:time(2)};
const i={agentEventId:uuid(7),resultAgentEventId:uuid(7),captureSessionId:uuid(8),profileRevision:hash("profile"),
 analysisJobId:event.analysisJobId,startedAt:event.startedAt,endedAt:event.endedAt};
const parent={version:1,state:"review_only",organizationId:scope.organizationId,cameraId:scope.cameraId,
 secondCameraId:scope.secondCameraId,profileId:scope.profileId,profileVersion:6,profileRevision:i.profileRevision,
 producerRelease:"synthetic",agentEventId:i.agentEventId,captureSessionId:i.captureSessionId,
 startedAt:time(-2),endedAt:time(2),prospectiveSince:t/1000-.1-3,
 observationRef:hash(scope.organizationId+scope.cameraId+i.profileRevision+i.agentEventId),
 samples:[-2,-1,0,1,2].map(k=>[uuid(22+k),hash("native"+k),time(k),"one_usable_zone_sample",[uuid(10)],k!==-2]),
 reviewCounts:{samples:5,person_frames:5,near:0,concurrent:0,inward:0,outward:0},reviewSpans:[],
 civil:"pending_independent_clock",secondAngle:"pending",sessionLink:"pending_authenticated_ingestion",
 quantity:"pending_independent_review",fiscal:"pending_independent_link",sourceRelease:false};
const raw=JSON.stringify({...parent,sourceRevision:hash("rubi-native-observation-v1\0"+JSON.stringify(parent))});
const ctx=productContext(raw,scope,event,i,uuid(11),t+3000)!;
const anchor={agentEventId:i.agentEventId,captureSessionId:i.captureSessionId,profileRevision:i.profileRevision,
 frameId:uuid(22),frameDigest:hash("native0"),capturedAt:time(0)};
const view=(name:string,counts:(number|null)[])=>counts.map((units,j)=>({at:time(j-1),digest:hash(name+j),units,confidence:.8}));
const make=()=>({version:1,anchor:{...anchor},frames:{general:view("a",[2,2,3]),checkout:view("b",[1,1,null])}});
const encode=(v:unknown)=>JSON.stringify(v);

test("one estimate per angle, no total, sale, physical exit, or inferred zero",()=>{
 assert.deepEqual(productSample(encode(make()),ctx),{atMs:t,hands:2,counter:1,generalRead:true,checkoutRead:true});
 const p=make();p.frames.general[0].confidence=.79;p.frames.checkout=view("b",[null,1,null]);
 assert.deepEqual(productSample(encode(p),ctx),{atMs:t,hands:null,counter:null,generalRead:true,checkoutRead:true});
 p.frames.general[0].units=0;
 assert.equal(productSample(encode(p),ctx),null);
});
test("native parent, scope, event, session, timestamps and both physical views are mandatory",()=>{
 assert.ok(ctx);
 assert.notEqual(ctx.key,productContext(raw,scope,event,i,uuid(12),t+3000)?.key);
 assert.equal(productContext(raw,{...scope,cameraId:uuid(40)},event,i,uuid(11),t+3000),null);
 assert.equal(productContext(raw,scope,event,i,uuid(11),t+8*86400000),null);
 assert.equal(productContext(raw.replace("native","other").replace("synthetic","changed"),scope,event,i,uuid(11),t+3000),null);
 const p=make();
 for(const change of [{frameDigest:hash("x")},{frameId:uuid(23)},{capturedAt:time(1)},{captureSessionId:uuid(77)}]){
  assert.equal(productSample(encode({...p,anchor:{...anchor,...change}}),ctx),null);
 }
 assert.equal(productSample(encode({...p,frames:{...p.frames,checkout:[]}}),ctx),null);
 p.frames.checkout[0].at=time(-1.2);
 assert.equal(productSample(encode(p),ctx),null);
 p.frames.checkout[0].at=time(-1);p.frames.checkout[0].digest=p.frames.general[1].digest;
 assert.equal(productSample(encode(p),ctx),null);
});
test("probe, duplicate fields, arbitrary actions and unbounded payloads never become counts",()=>{
 const probe=encode({version:1,probe:true,anchor});
 assert.ok(productRequest(probe));assert.equal(productSample(probe,ctx),null);
 for(const s of [encode({...make(),saleId:"foo"}),encode(make()).replace('"version":1','"version":2,"version":1'),
  " ".repeat(4096)+probe,encode({...make(),probe:true})])assert.equal(productRequest(s),null);
});
test("conditional create, exact replay, conflict, revoked authorization and no source release",async()=>{
 const data=new Map<string,string>(),signal=new AbortController().signal;
 let writes=0;
 const store={
  async read(k:string){return data.has(k)?{body:data.get(k)!}:null;},
  async cas(k:string,_:null,v:string){writes++;if(data.has(k))return false;data.set(k,v);return true;},
 };
 const ok=async()=>true,body=encode(make());
 const ack={ok:true,kind:"product_review_only",receipt:hash(body),sourceRelease:false};
 assert.equal(await persistProduct(body,ctx,store,async()=>false,signal),null);assert.equal(writes,0);
 assert.deepEqual(await persistProduct(body,ctx,store,ok,signal),ack);
 assert.deepEqual(await persistProduct(body,ctx,store,ok,signal),ack);
 const alt=make();alt.frames.general[1].units=4;
 assert.equal(await persistProduct(encode(alt),ctx,store,ok,signal),null);assert.equal(writes,1);
 let calls=0;
 assert.equal(await persistProduct(body,ctx,store,async()=>++calls===1,signal),null);
 assert.equal(await persistProduct(body,ctx,store,ok,AbortSignal.abort()),null);
});
