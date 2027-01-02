import {test} from "node:test";
import assert from "node:assert/strict";
import {evidenceDestination as route, type EvidenceReservation} from "../src/storage/evidence-routing";

const available={supabase:true,r2:true};
const id=(v:number)=>"20000000-0000-4000-8000-"+String(v).padStart(12,"0");
const scope={organizationId:id(1),siteId:id(2),cameraId:id(3)};
const item = {state:"new",capability:"both",rollout:{mode:"pilot",scopes:[scope]},expected:{
  ...scope, assetId:id(4),generationId:id(5),kind:"event-clip",sha256:"a".repeat(64),
  byteSize:1234,expiresAtMs:Date.UTC(2031,0,1)}} as const satisfies EvidenceReservation;

test("pilots are scoped by organization, site and camera",()=>{
  assert.equal(route(item,available),"r2");
  for (const field of ["organizationId","siteId","cameraId"])
    assert.equal(route({...item,expected:{...item.expected,[field]:id(7)}},available),"supabase");
});
test("an explicit all mode includes future tenants and preserves incompatible clients",()=>{
  const all={...item,rollout:{mode:"all"},expected:{...item.expected,organizationId:id(6)}} as const;
  assert.equal(route(all,available),"r2");
  assert.equal(route({...all,capability:"signed-supabase"},available),"supabase");
  assert.equal(route({...all,rollout:{mode:"off"}},available),"supabase");
  assert.equal(route({...all,capability:"binary-v1"},{...available,r2:false}),"unavailable");
  assert.equal(route(all,{...available,r2:false}),"supabase");
});
test("a retry never moves an existing generation and a rollback can still read both stores",()=>{
  for (const provider of ["supabase","r2"] as const) {
    for(const state of ["reserved","verified"] as const) {
      const r={state,provider,capability:"both"} as const;
      assert.equal(route(r,available),provider);
      assert.equal(route(r,{...available,[provider]:false}),"unavailable");
    }
  }
  assert.equal(route({state:"reserved",provider:"r2",capability:"signed-supabase"},available),"unavailable");
});
test("a missing, protected from access or deleted record cannot route to a legacy copy",()=>{
  for (const state of ["missing","deleted","invalid","blocked"] as const)
    assert.equal(route({state},available),"unavailable");
});
