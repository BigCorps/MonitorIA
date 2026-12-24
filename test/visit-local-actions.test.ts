import test from "node:test";
import assert from "node:assert/strict";
import { planVisitDay } from "../src/lib/visit-day";
import { reviewLocalActions, type LocalActionSource } from "../src/lib/visit-local-actions";

const start=Date.parse("2026-10-22T00:00:00Z"),end=start+86400000;
const fromMs=start+10000,toMs=fromMs+20000;
const site={organizationId:"org",siteId:"shop"};
const fiscal={moduleId:"m",terminalId:"terminal",provider:"onii",branchCode:"branch"};
const entrance={cameraId:"front",agentId:"a",profileRevision:"a".repeat(64)};
const checkout={cameraId:"top",agentId:"b",profileRevision:"b".repeat(64)};
const grant={...site,bindingRevision:"g",authorized:true,allowedFromMs:start,allowedUntilMs:end+1};
const day=planVisitDay({...site,...fiscal,mode:"compare",revision:"g",timeZone:"UTC",
  validFromMs:start,validUntilMs:end+1,entrance,checkout},[
  {...grant,...entrance,role:"entrance",fiscal:null},{...grant,...checkout,role:"checkout",fiscal},
],{fromMs:start,toMs:end},"local",end);
assert.equal(day.mode,"compare");
const scope=day.plan.scope,spans=[{fromMs,toMs,verified:true,clockConsistent:true}];
const video={entrance:{...entrance,scope,role:"entrance",spans},checkout:{...checkout,scope,role:"checkout",spans}} as const;
const eventId="82a059c8-7046-4239-8d60-5700370fc921";

function receipt(returned=false) {
  // First and last references are for the doorway, not merchandise.
  const anchors=[1,4,5,6,10].map((s,i)=>({capturedAt:new Date(fromMs+s*1000).toISOString(),
    frameId:"eef0293e-2e8b-5557-93da-afd3605ff45"+i,sha256:String(i).repeat(64)}));
  const id="market-product-"+anchors[1].frameId,confidence=.84;
  const rel={subjectType:"person",subjectTrackId:"p",objectType:"object",objectTrackId:id,confidence,zoneIds:["aisle"]};
  const kind=returned?"object_moved":"object_removed";
  return {eventId,profileRevision:entrance.profileRevision,resolution:"qwen",reason:"qwen_supported_candidate",anchors,
    metrics:{qwen:"completed",qwenCalls:1,durationMs:20000,coverage:{frames:33,sampledMs:19200,gaps:[] as string[]}},
    canonical:{primaryEventType:kind,requiresReview:true,reviewReasons:["market_local_merchandise_candidate"],
      tags:[returned?"market_merchandise_return_review":"market_merchandise_removal_review"],
      people:[{localTrackId:"p",confidence}],objects:[{localTrackId:id,state:returned?"moved":"removed",confidence}],
      observations:[{type:kind,offsetSeconds:6,confidence}],
      entityRelations:[...(returned?[{...rel,relationType:"carries",offsetSeconds:4}]:[]),
        {...rel,relationType:returned?"places":"removes",offsetSeconds:6}]}};
}

function review(ordinaryResult:unknown,change:Partial<LocalActionSource>={}) {
  return reviewLocalActions(day,{...video.entrance,video,fromMs,toMs,eventId,provenance:"local_verified",ordinaryResult,...change});
}

test("three merchandise anchors among access anchors select one private interval, never units",()=>{
  for(const returned of [true,false]) assert.deepEqual(review(receipt(returned)),{
    state:"review_only",assessmentKey:scope.assessmentKey,
    windows:[{eventId,action:returned?"return":"remove",fromMs:fromMs+4000,toMs:fromMs+6001}]});
});

test("an object placed in a bag cannot become a return",()=>{
  const r=receipt(true);
  r.canonical.tags.push("market_concealment_candidate");
  assert.equal(review(r).state,"hold");
  r.canonical.tags.shift();
  assert.equal(review(r).state,"hold");
});

test("require qualified provenance and the same camera, event and profile",()=>{
  for(const edit of [{provenance:"unknown" as const},{...video.checkout},{eventId:"another"},
    {scope:{...scope,site:"foreign"}},{profileRevision:"changed"}])
    assert.equal(review(receipt(),edit).state,"hold");
  assert.equal(review({...receipt(),profileRevision:checkout.profileRevision}).state,"hold");
  assert.equal(reviewLocalActions({mode:"off",reason:"disabled"},{...video.entrance,video,eventId,
    fromMs,toMs,provenance:"unknown",ordinaryResult:null}).state,"off");
});

test("missing frame, gap, repeated image or unreliable clock means hold",()=>{
  for(const raw of [null,{status:"inconclusive",reason:"deadline"},{...receipt(),resolution:"local"}])
    assert.equal(review(raw).state,"hold");
  const r=receipt(),a=r.anchors;
  for(const anchors of [[a[1],a[3],a[4]],[a[1],{...a[2],sha256:a[1].sha256},a[3]],
    [a[2],a[1],a[3]],[a[1],a[2],{...a[3],capturedAt:new Date(toMs).toISOString()}]])
    assert.equal(review({...r,anchors}).state,"hold");
  assert.equal(review(r,{video:{...video,entrance:{...video.entrance,spans:[{...spans[0],clockConsistent:false}]}}}).state,"hold");
  r.metrics.coverage.gaps.push("capture_gap");
  assert.equal(review(r).state,"hold");
});

test("tag alone, wrong actor, wrong action clock or missing carrying evidence cannot qualify",()=>{
  const r=receipt(true),[first,last]=r.canonical.entityRelations;
  for(const entityRelations of [[],[last],[{...first,subjectTrackId:"other"},last],
    [first,{...last,offsetSeconds:7}],[first,{...last,confidence:.79}]])
    assert.equal(review({...r,canonical:{...r.canonical,entityRelations}}).state,"hold");
  r.canonical.observations=[];
  assert.equal(review(r).state,"hold");
});

test("a pending station candidate locates the second view without asserting any action",()=>{
  const r=receipt(),meta={provenance:"station_metadata"} as const;
  const pending={...r,resolution:"local",reason:"market_review_pending",anchors:r.anchors.slice(1,4),
    metrics:{...r.metrics,qwen:"inconclusive"}};
  assert.deepEqual(review(pending,meta),{state:"locate_only",eventId,assessmentKey:scope.assessmentKey,
    range:{fromMs:fromMs+4000,toMs:fromMs+6001}});
  assert.equal(review(pending,{...meta,video:{...video,checkout:{...video.checkout,spans:[]}}}).state,"hold");
  assert.equal(review({...pending,anchors:r.anchors},meta).state,"hold");
  assert.equal(review(r,meta).state,"hold");
});
