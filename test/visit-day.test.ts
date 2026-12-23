import test from "node:test";
import assert from "node:assert/strict";
import { oniiDayWindow } from "../src/pdv/onii-daily-archive";
import type {VisitComparison, VisitGrant} from "../src/lib/visit-comparison";
import { planVisitDay, visitDayCoverage, type ActiveVisitDay,
  type VisitInputs } from "../src/lib/visit-day";
import { compareClosedVisitDay, indexVisitJourneys, visitTiming, type EntranceSession } from "../src/lib/visit-journeys";

const bounds=oniiDayWindow("2026-12-23");
const fromMs=Date.parse(bounds.start), toMs=Date.parse(bounds.end);
const period={fromMs,toMs}, now=toMs+3600_000;
const fiscal={moduleId:"module",branchCode:"branch",terminalId:"terminal",provider:"onii"};
const site={organizationId:"org",siteId:"store"};
const entrance={cameraId:"general",agentId:"ga",profileRevision:"v6"};
const checkout={cameraId:"checkout",agentId:"ca",profileRevision:"v4"};
const config:VisitComparison={...site,...fiscal,entrance,checkout,mode:"compare",timeZone:"America/Sao_Paulo",
  revision:"rev",validFromMs:fromMs,validUntilMs:now+10000};
const grant={...site,authorized:true,bindingRevision:"rev",allowedFromMs:fromMs,allowedUntilMs:now+10000};
const grants:VisitGrant[]=[{...grant,...entrance,role:"entrance",fiscal:null},
  {...grant,...checkout,role:"checkout",fiscal}];
function day(start=fromMs,checked=now) {
  const d=planVisitDay({...config,validFromMs:start},grants,period,"snapshot-v1",checked);
  assert.equal(d.mode,"compare");
  return d;
}
const full=day();
function span(start=fromMs, end=toMs) {
  return {fromMs:start,toMs:end,verified:true,clockConsistent:true};
}
function video(d:ActiveVisitDay):VisitInputs {
  const scope=d.plan.scope, spans=[span(d.plan.window.fromMs,d.plan.window.toMs)];
  return {entrance:{...entrance,scope,role:"entrance",spans},checkout:{...checkout,scope,role:"checkout",spans}};
}
function emptyBatch(v:VisitInputs) {
  return {video:v,entrance:{...v.entrance,complete:true,rows:[]},checkout:{...v.checkout,complete:true,rows:[]}};
}
function samples(d:ActiveVisitDay) {
  const closure={scope:d.plan.scope,day:period,state:"settled" as const,confirmedAtMs:toMs+300000};
  const current={assessmentKey:d.plan.scope.assessmentKey,complete:true,visits:1,linked:0,inconclusive:1,
    checkedAlerts:0,falseAlerts:0,qwenCalls:1,qwenSeconds:30,lunaCalls:5,vercelMediaBytes:500,costCents:200};
  return {closure,current,candidate:{...current,costCents:100,lunaCalls:0,vercelMediaBytes:0}};
}

test("activation at 15:16 leaves the commercial day intact and disqualifies savings even after import",()=>{
  const start=Date.parse("2026-12-23T15:16:46-03:00"),d=day(start);
  assert.deepEqual(d.day,period);
  assert.equal(d.plan.window.fromMs,start);
  const {closure,current,candidate}=samples(d);
  const result=compareClosedVisitDay(d,emptyBatch(video(d)),closure,current,candidate);
  assert.equal(result.state,"partial");
  assert.equal(result.savingCents,null);
  assert.equal(result.beforeActivationMs,start-fromMs);
  assert.equal(result.remainingMs,0);
  assert.throws(()=>visitDayCoverage(d,video(full)),/mismatch/);
  const v=video(d);
  assert.throws(()=>visitDayCoverage(d,{...v,entrance:{...v.entrance,spans:[span()]}}),/outside_plan/);
});

test("before midnight the available suffix cannot stand in for the rest of today",()=>{
  const d=day(fromMs,fromMs+30000);
  assert.equal(d.closed,false);
  const result=visitDayCoverage(d,video(d));
  assert.equal(result.complete,false);
  assert.equal(result.remainingMs,toMs-fromMs-30000);
  const {current,candidate,closure}=samples(d);
  assert.equal(compareClosedVisitDay(d,emptyBatch(video(d)),closure,current,candidate).state,"partial");
});

test("off, partial civil days, grants starting late, wrong time zones and missing feeds fail closed",()=>{
  for(const [c,g,w] of [[undefined,grants,period],[config,grants,{...period,fromMs:fromMs+1000}],
    [config,grants,{...period,toMs:toMs+86400000}],[config,grants.slice(1),period],
    [config,[{...grants[0],allowedFromMs:fromMs+1},grants[1]],period],
    [{...config,timeZone:"UTC"},grants,period]] as const){
    const d=planVisitDay(c,g,w,"r",now);
    assert.equal(d.mode,"off");
  }
  const d=planVisitDay(undefined,grants,period,"",now);
  const {current,candidate,closure}=samples(full);
  assert.equal(compareClosedVisitDay(d,emptyBatch(video(full)),closure,current,candidate).state,"off");
  assert.equal(indexVisitJourneys(d,batch()).state,"off");
});

test("the day boundaries follow the configured zone even for a 23 hour day",()=>{
  const w={fromMs:Date.parse("2026-03-08T00:00:00-05:00"),toMs:Date.parse("2026-03-09T00:00:00-04:00")};
  const d=planVisitDay({...config,timeZone:"America/New_York",validFromMs:w.fromMs},
    grants.map(g=>({...g,allowedFromMs:w.fromMs})),w,"r",now);
  assert.equal(d.mode,"compare");
  assert.equal(visitDayCoverage(d,video(d)).complete,true);
});

test("coverage is the union per feed and gaps, unverified clips or clock drift do not count",()=>{
  const v=video(full),mid=fromMs+10000;
  const check=(spans:typeof v.entrance.spans)=>visitDayCoverage(full,{...v,entrance:{...v.entrance,spans}});
  const left=span(fromMs,mid),right=span(mid,toMs);
  const joined=check([right,left,left,span(mid-3000,mid+1000)]);
  assert.equal(joined.complete,true);
  assert.equal(joined.entrance.milliseconds,toMs-fromMs);
  const gap=check([left,span(mid+1,toMs),{...right,verified:false},{...right,clockConsistent:false}]);
  assert.equal(gap.complete,false);
  assert.equal(gap.entrance.contains(left),true);
  assert.equal(gap.entrance.contains(right),false);
  assert.equal(gap.entrance.milliseconds,toMs-fromMs-1);
  for(const change of [{profileRevision:"other"},{cameraId:"other"},{agentId:"other"},
    {scope:{...full.plan.scope,terminalScope:"other"}}]){
    assert.throws(()=>visitDayCoverage(full,{...v,checkout:{...v.checkout,...change}}),/mismatch/);
  }
});

test("only the same closed and settled revision with both feeds may compare cost",()=>{
  const {closure,current,candidate}=samples(full);
  const compare=(c:Parameters<typeof compareClosedVisitDay>[2],v=video(full))=>
    compareClosedVisitDay(full,{...batch(),video:v},c,current,candidate);
  const r=compare(closure);
  assert.equal(r.state,"complete");
  assert.equal(r.savingCents,100);
  const v=video(full);
  assert.equal(compare(closure,{...v,checkout:{...v.checkout,spans:[]}}).state,"partial");
  for (const stamp of [null,now+1,toMs-1]) assert.equal(compare({...closure,confirmedAtMs:stamp}).state,"partial");
  assert.equal(compare({...closure,state:"waiting"}).state,"partial");
  assert.throws(()=>compare({...closure,scope:{...closure.scope,assessmentKey:"old"}}),/closure_mismatch/);
  assert.throws(()=>compare({...closure,day:{...period,toMs:toMs-1}}),/closure_mismatch/);
  assert.equal(compareClosedVisitDay(full,emptyBatch(v),{...closure,state:"waiting"},current,
    {...candidate,lunaCalls:1}).state,"isolation_violation");
});

const scene={confidence:.9,visiblePersonCount:1,identityAmbiguity:"low",occlusionLevel:"none"};
function range(id:string,from:number,to:number) {
  return {id,closed:true,fromMs:fromMs+from*1000,toMs:fromMs+to*1000};
}
function entry(id="e1",a=10,b=50):EntranceSession {
  const r=range(id,a,b);
  return {...r,probablePeople:1,expectedChapters:1,chapters:[{
    id:"chapter-"+id,started_at:new Date(r.fromMs).toISOString(),ended_at:new Date(r.toMs).toISOString(),
    tags:["market_local_evidence","market_access_roundtrip_observed"],scene_complexity:scene,
    provenance:"local_verified"}]};
}
function batch(rows=[entry()],counter=[range("c1",15,40)]) {
  const v=video(full);
  return {video:v,entrance:{...v.entrance,complete:true,rows},checkout:{...v.checkout,complete:true,rows:counter}};
}
const state=(...args:Parameters<typeof batch>)=>{
  const result=indexVisitJourneys(full,batch(...args));
  assert.ok("observations" in result);
  return result.observations.map(x=>x.state);
};

test("a visit may bypass the checkout and time matching never assigns payment",()=>{
  assert.deepEqual(state([entry()],[]),["no_checkout_observation"]);
  assert.deepEqual(state([entry()],[range("c",50,60)]),["no_checkout_observation"]);
  const x=indexVisitJourneys(full,batch());
  assert.ok("observations" in x);
  assert.equal(x.observations[0].state,"time_only");
  assert.equal(x.observations?.[0].individualAttribution,"unconfirmed");
  assert.ok(!JSON.stringify(x).includes("chapter-"));
});

test("competing visits, a shared checkout or two checkout intervals remain ambiguous",()=>{
  assert.deepEqual(state([entry(),entry("e2",30,70)]),["ambiguous","ambiguous"]);
  assert.deepEqual(state([entry(),entry("e2",51,70)],[range("c",30,55)]),["ambiguous","ambiguous"]);
  assert.deepEqual(state([entry()],[range("x",10,20),range("y",21,30)]),["ambiguous"]);
  assert.deepEqual(state([entry()],[{...range("x",10,20),closed:false}]),["ambiguous"]);
});

test("same-event shortcuts cannot turn unverified chapters, groups or bad clocks into visits",()=>{
  const e=entry(), c=e.chapters[0];
  for(const row of [{...e,closed:false},{...e,probablePeople:2},{...e,expectedChapters:2},
    {...e,chapters:[{...c,provenance:"conventional" as const}]},
    {...e,chapters:[{...c,started_at:"2026-12-23T00:00:10"}]},
    {...e,chapters:[{...c,scene_complexity:{...scene,confidence:NaN}}]},
    {...e,chapters:[{...c,scene_complexity:{...scene,visiblePersonCount:2}}]},
    {...e,chapters:[{...c,tags:[]}]}]) assert.deepEqual(state([row]),["unconfirmed_access"]);
  const extra=entry("e2",60,65);
  assert.deepEqual(state([e,{...extra,chapters:[{...extra.chapters[0],id:c.id}]}]),["unconfirmed_access","unconfirmed_access"]);
});

test("the day may be partial even when a specific session is fully covered",()=>{
  const x=batch();
  const inspect=(n:number)=>indexVisitJourneys(full,{...x,video:{...x.video,
    checkout:{...x.video.checkout,spans:[span(fromMs,fromMs+n*1000)]}}});
  const covered=inspect(50),uncovered=inspect(49);
  const clipped=indexVisitJourneys(full,{...x,checkout:{...x.checkout,complete:false}});
  assert.equal(covered.state,"partial");
  assert.ok("observations" in uncovered && "observations" in clipped);
  assert.equal(covered.observations[0].state,"time_only");
  assert.equal(uncovered.observations[0].state,"insufficient_video");
  assert.equal(clipped.observations[0].state,"incomplete_batch");
  assert.throws(()=>indexVisitJourneys(full,{...x,entrance:{...x.entrance,agentId:"foreign"}}),/scope_mismatch/);
  assert.throws(()=>state([entry(),entry()]),/invalid_visit_session/);
  assert.throws(()=>state([entry("o",-5,0)]),/invalid_visit_session/);
});

test("a midnight crossing stays partial without losing other sessions",()=>{
  const x=batch([entry("before",-10,5),entry()],[range("x",15,30),range("after",86390,86430)]);
  const out=indexVisitJourneys(full,x);
  assert.equal(out.state,"partial");
  assert.equal(out.boundaries,2);
  assert.equal(out.observations?.[0].access,"crosses_boundary");
  assert.equal(out.observations?.[1].state,"time_only");
  const {current,candidate,closure}=samples(full);
  assert.equal(compareClosedVisitDay(full,x,closure,current,candidate).state,"partial");
});

test("partial batches, missing chapters and evidence narrower than a session cannot close the day",()=>{
  const {current,candidate,closure}=samples(full);
  const narrow={...entry(),toMs:fromMs+100000};
  assert.deepEqual(state([narrow],[range("c",75,80)]),["unconfirmed_access"]);
  const x=batch();
  for (const sample of [batch([narrow]),batch([{...entry(),expectedChapters:2}]),
    batch([{...entry(),closed:false}]),{...x,checkout:{...x.checkout,complete:false}}]){
    const out=compareClosedVisitDay(full,sample,closure,current,candidate);
    assert.equal(out.state,"partial");
    assert.equal(out.savingCents,null);
  }
});

test("unverified chapters and omitted sessions cannot pass as measured savings",()=>{
  const {current,candidate,closure}=samples(full);
  const e=entry();
  const untrusted=batch([{...e,chapters:[{...e.chapters[0],provenance:"unknown"}]}]);
  for(const input of [emptyBatch(video(full)),untrusted]){
    const result=compareClosedVisitDay(full,input,closure,current,candidate);
    assert.equal(result.state,"partial");
    assert.equal(result.savingCents,null);
  }
});

test("timing index agrees with an exhaustive reference for nested and adjacent windows",()=>{
  const create=(n:number,k:number)=>Array.from({length:n},(_,i)=>{
    const x=(i*k)%211;
    return range(String(i),x,x+(i%7)+1);
  });
  const a=create(110,7), b=create(58,29);
  const overlaps=(x:typeof a[number],y:typeof a[number])=>x.fromMs<y.toMs && y.fromMs<x.toMs;
  const expected=a.map(s=>{
    const hits=b.filter(other=>overlaps(s,other));
    return {checkoutCandidates:hits.length,competing:a.some(x=>x!==s && overlaps(s,x)) ||
      hits.length>1 || hits.some(h=>a.some(x=>x!==s && overlaps(x,h)))};
  });
  assert.deepEqual(visitTiming(a,b),expected);
  assert.throws(()=>visitTiming(a,[range("x",10,10)]),/invalid_visit_timing/);
});

test("door review requires the entrance binding and trusted video before reading pixels",async()=>{
  const {planDoorReview}=await import("../src/lib/visit-door");
  const v=video(full), from=fromMs+30000;
  let reads=0;
  function* read() {
    reads++;
    for(let i=0;i<4;i++) yield {atMs:i*500,width:32,height:32,continuityReset:false,
      detections:[],luma:new Uint8Array(1024).fill(i%2*255)};
  }
  const door={zone_type:"entry",polygon:[{x:.3,y:.2},{x:.6,y:.2},{x:.6,y:.5},{x:.3,y:.5}]} as const;
  const source={...v.entrance,video:v,door,frames:read(),fromMs:from,toMs:from+2000};
  for(const other of [{...source,...v.checkout},{...source,profileRevision:"stale"},
    {...source,fromMs:fromMs-1},{...source,video:{...v,entrance:{...v.entrance,spans:[]}}}]) {
    assert.equal(planDoorReview(full,other).state,"hold");
  }
  assert.equal(reads,0);
  const r=planDoorReview(full,source);
  assert.equal(r.state,"review_only");
  assert.equal(reads,1);
  assert.equal(r.assessmentKey,full.plan.scope.assessmentKey);
  assert.deepEqual(r.windows,[{fromMs:from,toMs:from+2000,motion:true,personNearDoor:false,simultaneous:false}]);
});
