import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import type {SupabaseClient} from "@supabase/supabase-js";
import {loadLocalPdvCaptureGrants,loadLocalPdvCaptureGrantsStrict} from "../src/pdv/local-receipt-clip-queue";

const org="11111111-1111-4111-8111-111111111111";
const agent="22222222-2222-4222-8222-222222222222";
const cam="33333333-3333-4333-8333-333333333333";
const moduleId="44444444-4444-4444-8444-444444444444";
const zone="55555555-5555-4555-8555-555555555555";
const profile="66666666-6666-4666-8666-666666666666";
const site="77777777-7777-4777-8777-777777777777";
const now=Date.parse("2026-12-24T16:00:00Z"),start=new Date(now-86400000).toISOString(),end=new Date(now+7200000).toISOString();
const polygon=[{x:.1,y:.1},{x:.8,y:.1},{x:.8,y:.7},{x:.1,y:.7}];
const scope={organizationId:org,agentId:agent,cameraIds:[cam],includeOnii:true};
const fixtures:Record<string,unknown>={
 pdv_temporal_gates:{enabled:true},
 agent_pdv_modules:[{id:moduleId,agent_id:agent,site_id:site,organization_id:org,provider:"onii",branch_code:"unit",activated_at:start,sales_visible_from:start}],
 agent_pdv_terminals:[{module_id:moduleId,terminal_id:"1",camera_id:cam,zone_id:zone}],
 cameras:{id:cam,pairing_status:"paired"}, camera_zones:{camera_profile_id:profile,zone_type:"service",polygon},
 camera_entitlements:{monitoring_allowed:true,plan_code:"intensive",clip_enabled:true,access_source:"subscription",period_starts_at:start,period_ends_at:end},
 agent_cameras:{camera_id:cam}, agents:{id:agent}, camera_profiles:{id:profile},
 pdv_active_local_zone:[{profile_id:profile,polygon}],
};
function db(overrides:Record<string,unknown>={},fail="",reject=false){
 const requested:string[]=[];
 const answer=(key:string)=> {
  requested.push(key);
  if(key===fail&&reject)return Promise.reject(new Error("network"));
  return Promise.resolve(key===fail?{error:{code:"08006"},data:null}:{error:null,data:key in overrides?overrides[key]:fixtures[key]});
 };
 const from=(table:string)=>{
  const q={select:()=>q,eq:()=>q,neq:()=>q,not:()=>q,in:()=>q,
   maybeSingle:()=>answer(table),limit:()=>answer(table)};
  return q;
 };
 return {client:{from,rpc:(name:string)=>answer(name)} as unknown as SupabaseClient,requested};
}
test("only the strict Onii caller distinguishes unavailable lookup from a confirmed denial",async t=>{
 const old=process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED;process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED="true";
 t.after(()=>{if(old===undefined)delete process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED;else process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED=old;});
 await t.test("authorized exact scope",async()=>{
  const a=db();const rows=await loadLocalPdvCaptureGrantsStrict(a.client,scope,now);
  assert.equal(rows.length,1);assert.equal(rows[0].moduleId,moduleId);assert.equal(rows[0].cameraId,cam);assert.equal(rows[0].captureEndsAt,end);
 });
 for(const table of ["pdv_temporal_gates","agent_pdv_modules","agent_pdv_terminals","cameras","camera_zones","camera_entitlements","agent_cameras","agents","camera_profiles"]){
  await t.test(table+" errors fail closed with explicit unavailability",async()=>{
   await assert.rejects(loadLocalPdvCaptureGrantsStrict(db({},table).client,scope,now),/pdv_grant_unavailable/);
   assert.deepEqual(await loadLocalPdvCaptureGrants(db({},table).client,scope,now),[]);
  });
 }
 for(const table of ["agent_pdv_modules","agent_pdv_terminals"]){
  await t.test(table+" malformed array result is unavailable",async()=>{
   await assert.rejects(loadLocalPdvCaptureGrantsStrict(db({[table]:null}).client,scope,now),/pdv_grant_unavailable/);
  });
 }
 await t.test("transport rejection is not a denial",async()=>{
  await assert.rejects(loadLocalPdvCaptureGrantsStrict(db({},"pdv_temporal_gates",true).client,scope,now),/network/);
 });
 await t.test("failed active-zone mapping cannot be treated as revoked",async()=>{
  await assert.rejects(loadLocalPdvCaptureGrantsStrict(db({camera_profiles:null},"pdv_active_local_zone").client,scope,now),/pdv_grant_unavailable/);
 });
 for(const [description,overrides] of Object.entries({
  "gate disabled":{pdv_temporal_gates:{enabled:false}},
  "no module":{agent_pdv_modules:[]},
  "camera not paired":{cameras:{pairing_status:"unpaired"}},
  "agent disabled":{agents:null},
  "association removed":{agent_cameras:null},
  "entitlement revoked":{camera_entitlements:{...fixtures.camera_entitlements as object,monitoring_allowed:false}},
  "entitlement expired":{camera_entitlements:{...fixtures.camera_entitlements as object,period_ends_at:start}},
  "zone no longer mapped":{camera_profiles:null,pdv_active_local_zone:[]},
 })){
  await t.test(description+" still denies",async()=>assert.deepEqual(await loadLocalPdvCaptureGrantsStrict(db(overrides).client,scope,now),[]));
 }
});
test("Onii recovery switches both methods to strict grant lookup and distinct HTTP statuses",()=>{
 const route=readFileSync(new URL("../app/api/integrations/onii-recovery/route.ts",import.meta.url),"utf8");
 assert.match(route,/if\(rows\.error\|\|!Array\.isArray\(rows\.data\)\)throw new Error\("module_lookup_unavailable"\)/);
 assert.match(route,/if\(rows\.data\.length!==1\)return null/);
 assert.match(route,/loadLocalPdvCaptureGrantsStrict\(db,/);
 assert.match(route,/if\(!rate\.allowed\)throw new OniiRateLimited/);
 assert.match(route,/status:429/);assert.match(route,/status:503/);
 assert.equal((route.match(/if\(!auth\)return reply\(\{ok:false,error:"unauthorized"\},401\)/g)??[]).length,2);
 assert.equal((route.match(/catch\(error\)\{return scopeFailure\(error\);\}/g)??[]).length,2);
});
