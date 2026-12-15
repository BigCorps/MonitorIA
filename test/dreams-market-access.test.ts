import test from "node:test";
import assert from "node:assert/strict";
import type {AnalyzedEvent} from "../src/contracts/analyzed-event";
import {guardDreamsMarketAccess,IDEAL_ACCESS_ZONE as access,IDEAL_INTERIOR_ZONES,MARKET_JOURNEY_GOAL,resolveMarketVisualScope,qualifyLocalMarketEvent} from "../src/lib/dreams-market-visual-pilot";
const inside=IDEAL_INTERIOR_ZONES[1];
const scope={organizationId:"551ce365-83ed-40b4-9b28-574e0adb228f",cameraId:"95e7288a-575b-4921-872e-8300837b93bf",startedAt:"2026-12-15T00:00:00Z",frames:[0,3,6].map(s=>({capturedAt:new Date(Date.parse("2026-12-15T00:00:00Z")+s*1000).toISOString()}))};
const relation=(relationType:string,objectTrackId:string,offsetSeconds:number,subjectTrackId="p")=>({relationType,objectTrackId,offsetSeconds,subjectTrackId,subjectType:"person",objectType:"zone",zoneIds:[objectTrackId],confidence:.9,description:"Pessoa cruza acesso ou ocupa piso observado"});
const fixture=(relations:unknown[],tags:string[]=[])=>({primaryEventType:"person_entered",headline:"Entrada",summary:"Entrada",people:[{localTrackId:"p",confidence:.9},{localTrackId:"q",confidence:.9}],entityRelations:relations,tags}) as unknown as AnalyzedEvent;
test("exterior only cannot establish entry",()=>{
 const r=guardDreamsMarketAccess(fixture([relation("enters",access,0)],["market_access_entry_observed"]),scope);
 assert.equal(r.primaryEventType,"scene_change");assert.equal(r.tags.length,0);
});
test("entry and exit require a real interior observation for same track",()=>{
 const entry=relation("enters",access,0),interior=relation("occupies",inside,3),exit=relation("exits",access,6);
 assert.ok(guardDreamsMarketAccess(fixture([entry,interior,exit]),scope).tags.includes("market_access_roundtrip_observed"));
 assert.ok(!guardDreamsMarketAccess(fixture([entry,relation("occupies",inside,3,"q"),exit]),scope).tags.length);
 assert.ok(!guardDreamsMarketAccess(fixture([entry,interior,exit]),{...scope,frames:scope.frames.slice(0,1)}).tags.length);
});
test("other cameras unchanged",()=>{const e=fixture([]);assert.equal(guardDreamsMarketAccess(e,{...scope,cameraId:"other"}),e)});

test("generic journey requires explicit goal, configured access and customer interior; checkout alone is not enough",()=>{
 const cameraId="another-camera",organizationId="another-org";
 const profile={cameraId,monitoringGoals:[MARKET_JOURNEY_GOAL],zones:[{id:"door",type:"entry"},{id:"floor",type:"general",personRoleHint:"customer"},{id:"cashier",type:"service"},{id:"street",type:"ignore"}]};
 assert.deepEqual(resolveMarketVisualScope(organizationId,cameraId,profile),{accessZoneIds:["door"],interiorZoneIds:["floor"]});
 assert.equal(resolveMarketVisualScope(organizationId,cameraId,{...profile,monitoringGoals:[]}),null);
 assert.equal(resolveMarketVisualScope(organizationId,cameraId,{...profile,zones:profile.zones.filter(z=>z.id!=="floor")}),null);
 assert.equal(resolveMarketVisualScope(organizationId,"different-camera",profile),null);
 const genericScope={...scope,organizationId,cameraId,profile};
 const entered=relation("enters","door",0),internal=relation("occupies","floor",3),exited=relation("exits","door",6);
 assert.ok(guardDreamsMarketAccess(fixture([entered,internal,exited]),genericScope).tags.includes("market_access_roundtrip_observed"));
 assert.ok(!guardDreamsMarketAccess(fixture([relation("enters","street",0),internal,exited]),genericScope).tags.includes("market_access_roundtrip_observed"));
 assert.ok(!guardDreamsMarketAccess(fixture([entered,relation("occupies","cashier",3),exited]),genericScope).tags.length);
});

test("local market evidence requires distinct anchors and a covered local result",()=>{
 const anchors=scope.frames.map((f,i)=>({...f,frameId:"f"+i,sha256:String(i).repeat(64)}));
 const local={...scope,anchors,gaps:[],resolution:"local" as const};
 const event=fixture([relation("enters",access,0),relation("occupies",inside,3),relation("exits",access,6)],["market_concealment_review"]);
 const result=qualifyLocalMarketEvent(event,local);
 assert.ok(result.tags.includes("market_access_roundtrip_observed"));
 assert.ok(result.tags.includes("market_local_evidence"));
 assert.ok(!result.tags.includes("market_concealment_review"));
 for(const s of [{...local,gaps:["capture_gap"]},{...local,resolution:"inconclusive" as const},{...local,anchors:[anchors[0]!,anchors[0]!,anchors[2]!]}]){
  const r=qualifyLocalMarketEvent(event,s);assert.ok(!r.tags.includes("market_local_evidence"));assert.ok(!r.tags.includes("market_access_roundtrip_observed"));
 }
});
