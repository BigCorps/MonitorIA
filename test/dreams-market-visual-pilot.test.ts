import test from "node:test";
import assert from "node:assert/strict";
import {guardDreamsMarketConcealment} from "../src/lib/dreams-market-visual-pilot";
import type {AnalyzedEvent} from "../src/contracts/analyzed-event";
const scope={organizationId:"551ce365-83ed-40b4-9b28-574e0adb228f",cameraId:"95e7288a-575b-4921-872e-8300837b93bf",startedAt:"2026-12-15T00:00:00Z",frames:[0,3,6].map(s=>({capturedAt:new Date(Date.parse("2026-12-15T00:00:00Z")+s*1000).toISOString()}))};
const event={primaryEventType:"object_moved",headline:"Produto movido",summary:"Produto movido",tags:["market_concealment_candidate"],reviewReasons:[],requiresReview:false,confidence:.9,people:[{localTrackId:"p",confidence:.9}],objects:[{localTrackId:"o",confidence:.9,label:"pacote"}],observations:[{description:"Pessoa coloca o pacote de produto no bolso",offsetSeconds:6,confidence:.9}],entityRelations:[{relationType:"removes",subjectType:"person",subjectTrackId:"p",objectType:"object",objectTrackId:"o",description:"Pessoa retira pacote de produto",offsetSeconds:3,confidence:.9},{relationType:"places",subjectType:"person",subjectTrackId:"p",objectType:"object",objectTrackId:"o",description:"Pessoa coloca pacote de produto no bolso",offsetSeconds:6,confidence:.9}]} as unknown as AnalyzedEvent;
test("linked product placement is reviewable, never a theft conclusion",()=>{
 const r=guardDreamsMarketConcealment(event,scope);
 assert.equal(r.primaryEventType,"unusual_activity");assert.equal(r.requiresReview,true);assert.ok(r.tags.includes("market_concealment_review"));
});
test("single frame, unrelated object or personal item cannot establish concealment",()=>{
 const cases: [AnalyzedEvent, typeof scope][] = [[event,{...scope,frames:scope.frames.slice(0,1)}],[{...event,objects:[{...event.objects[0]!,label:"celular"}]},scope],[{...event,entityRelations:event.entityRelations.slice(1)},scope]];
 for(const [e,s] of cases){
  const r=guardDreamsMarketConcealment(e,s);assert.equal(r.primaryEventType,"scene_change");assert.ok(!r.tags.includes("market_concealment_review"));
 }
});
test("normal events and other cameras are unchanged",()=>{
 const routine={...event,tags:[]};assert.equal(guardDreamsMarketConcealment(routine,scope),routine);
 assert.equal(guardDreamsMarketConcealment(event,{...scope,cameraId:"other"}),event);
});

import {marketEventPresentation} from "../src/lib/market-event-presentation";
const localReview={tags:["market_local_evidence","market_concealment_review"],eventType:"unusual_activity",requiresReview:true,humanVerdict:null,confidence:.9};
test("only qualified local visual review receives adverse presentation",()=>{
 const r=marketEventPresentation(localReview);
 assert.equal(r?.title,"Situação adversa");assert.equal(r?.status,"Divergência visual · revisar");
 assert.match(r?.note??"",/Não comprova furto nem falta de pagamento/);
});
test("fiscal cards, pending work, legacy events and human decisions remain unchanged",()=>{
 for(const options of [{processing:true},{linkedSale:true},{checkoutActivity:true}]){
  assert.equal(marketEventPresentation(localReview,options),null);
 }
 for(const patch of [{tags:["market_concealment_review"]},{tags:["market_local_evidence","market_gesture_unverified","market_concealment_review"]},{tags:["market_local_evidence","market_concealment_candidate"]},{tags:["market_local_evidence","market_access_roundtrip_observed"]},{humanVerdict:"incorrect"},{humanVerdict:"confirmed"},{requiresReview:false},{confidence:0},{eventType:"scene_change"}]){
  assert.equal(marketEventPresentation({...localReview,...patch}),null);
 }
});
