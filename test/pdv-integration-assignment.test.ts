import test from "node:test";
import assert from "node:assert/strict";
import type {SupabaseClient} from "@supabase/supabase-js";
import {loadIntegrationAssignments,loadIntegrationAssignmentGroups} from "../src/pdv-legal/integration-assignment";
const org="11111111-1111-4111-8111-111111111111",camera="22222222-2222-4222-8222-222222222222",zone="33333333-3333-4333-8333-333333333333",profile="44444444-4444-4444-8444-444444444444",id="55555555-5555-4555-8555-555555555555";
const shape=[{x:0,y:0},{x:1,y:0},{x:1,y:1}];const now=Date.parse("2026-10-28T12:00:00Z");
function fixture(){
 const calls:{table:string;filters:[string,unknown][]}[]=[];
 const rows:Record<string,unknown>={pdv_legal_connections:{id,status:"paused"},pdv_visual_pilot_gates:{enabled:true},pdv_legal_camera_bindings:[{camera_id:camera,zone_id:zone,branch_code:"37766",terminal_id:"AABBCCDDEEFF",status:"draft"}],cameras:{id:camera,pairing_status:"paired",operational_access_enabled:true},camera_entitlements:{monitoring_allowed:true,plan_code:"intensive",clip_enabled:true,capture_ends_at:null},camera_zones:{camera_profile_id:profile,polygon:shape,zone_type:"service"},camera_profiles:{id:profile},pdv_visual_calibrations:[{id,profile_id:profile,zone_polygon:shape,measured_at:"2026-10-28T11:00:00Z",clock_offset_seconds:0,uncertainty_ms:20,approval_reference:"approved-ref"}]};
 const from=(table:string)=>{const call={table,filters:[] as [string,unknown][]};calls.push(call);const result=()=>({data:rows[table],error:null});const query={select:()=>query,eq:(k:string,v:unknown)=>{call.filters.push([k,v]);return query;},is:(k:string,v:unknown)=>{call.filters.push([k,v]);return query;},limit:()=>query,order:()=>query,abortSignal:()=>query,maybeSingle:async()=>result(),then:(resolve:(v:unknown)=>unknown,reject:(v:unknown)=>unknown)=>Promise.resolve(result()).then(resolve,reject)};return query;};
 const admin={from} as unknown as Pick<SupabaseClient,"from">;
 const env={PDV_INTEGRATION_AGENT_ENABLED:"true",PDV_LEGAL_PILOT_CONFIG_ENABLED:"true",PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED:"true",PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED:"true",PDV_LEGAL_PILOT_ORGANIZATION_ID:org,PDV_LEGAL_VERIFIED_TERMINALS_JSON:JSON.stringify([{organizationId:org,branchId:"37766",terminalIds:["AABBCCDDEEFF"]}])};
 return {admin,env,rows,calls};
}
test("capability assignment is OFF by default and foreign organization does not query",async()=>{
 const f=fixture();assert.deepEqual(await loadIntegrationAssignments(f.admin,org,[camera],{env:{},nowMs:now}),{});assert.equal(f.calls.length,0);
 assert.deepEqual(await loadIntegrationAssignments(f.admin,camera,[camera],{env:f.env,nowMs:now}),{});assert.equal(f.calls.length,0);
});
test("assignment has short expiry and no credentials; every privileged read is tenant scoped",async()=>{
 const f=fixture(),r=await loadIntegrationAssignments(f.admin,org,[camera],{env:f.env,nowMs:now});
 assert.equal(r[camera]?.integrationId,id);assert.equal(r[camera]?.expiresAt,"2026-10-28T12:05:00.000Z");assert.deepEqual(r[camera]?.capabilities,["pdv_temporal_v1"]);
 assert.doesNotMatch(JSON.stringify(r),/password|credential|rtsp|approval-ref/i);
 for(const c of f.calls)assert.ok(c.filters.some(([k,v])=>k==="organization_id"&&v===org),c.table);
});
test("rights, stale calibration, changed zone and duplicate terminal fail closed",async()=>{
 for(const mutate of [(f:ReturnType<typeof fixture>)=>{f.rows.camera_entitlements={monitoring_allowed:false,clip_enabled:true,capture_ends_at:null};},(f:ReturnType<typeof fixture>)=>{f.rows.camera_zones={camera_profile_id:profile,polygon:[{x:0,y:0},{x:.5,y:0},{x:1,y:1}],zone_type:"service"};},(f:ReturnType<typeof fixture>)=>{(f.rows.pdv_visual_calibrations as Record<string,unknown>[])[0]!.measured_at="2026-10-26T12:00:00Z";},(f:ReturnType<typeof fixture>)=>{(f.rows.pdv_legal_camera_bindings as unknown[]).push({camera_id:zone,zone_id:zone,branch_code:"37766",terminal_id:"aabbccddeeff",status:"draft"});}]){const f=fixture();mutate(f);assert.deepEqual(await loadIntegrationAssignments(f.admin,org,[camera],{env:f.env,nowMs:now}),{});}
});
test("assignment expires with entitlement and revoked or inactive context has no capability",async()=>{
 const f=fixture();f.rows.camera_entitlements={monitoring_allowed:true,plan_code:"intensive",clip_enabled:true,capture_ends_at:"2026-10-28T12:01:00Z"};
 assert.equal((await loadIntegrationAssignments(f.admin,org,[camera],{env:f.env,nowMs:now}))[camera]?.expiresAt,"2026-10-28T12:01:00.000Z");
 f.rows.camera_profiles=null;assert.deepEqual(await loadIntegrationAssignments(f.admin,org,[camera],{env:f.env,nowMs:now}),{});
 f.rows.camera_profiles={id:profile};f.rows.pdv_visual_pilot_gates={enabled:false};assert.deepEqual(await loadIntegrationAssignments(f.admin,org,[camera],{env:f.env,nowMs:now}),{});
});

test("relative PDV capture needs integration authorization but not absolute clock calibration",async()=>{
 const f=fixture();f.rows.pdv_temporal_gates={enabled:true};f.rows.pdv_visual_calibrations=[];
 const r=await loadIntegrationAssignments(f.admin,org,[camera],{env:{...f.env,PDV_INTEGRATION_AGENT_ENABLED:"false",PDV_TEMPORAL_API_ENABLED:"true"},nowMs:now});
 assert.equal(r[camera]?.integrationId,id);assert.equal(r[camera]?.consentReference,id);
 assert.ok(!f.calls.some(c=>c.table==="pdv_visual_calibrations"));
 f.rows.pdv_temporal_gates={enabled:false};assert.deepEqual(await loadIntegrationAssignments(f.admin,org,[camera],{env:{...f.env,PDV_TEMPORAL_API_ENABLED:"true"},nowMs:now}),{});
});

test("one camera can authorize two distinct service zones and terminals without misleading a legacy singleton",async()=>{
 const f=fixture(),otherZone="66666666-6666-4666-8666-666666666666",otherTerminal="FC77706E2048";
 (f.rows.pdv_legal_camera_bindings as unknown[]).push({camera_id:camera,zone_id:otherZone,branch_code:"37766",terminal_id:otherTerminal,status:"draft"});
 f.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON=JSON.stringify([{organizationId:org,branchId:"37766",terminalIds:["AABBCCDDEEFF",otherTerminal]}]);
 f.rows.pdv_temporal_gates={enabled:true};f.rows.pdv_visual_calibrations=[];
 const env={...f.env,PDV_TEMPORAL_API_ENABLED:"true"};
 const groups=await loadIntegrationAssignmentGroups(f.admin,org,[camera],{env,nowMs:now});
 assert.deepEqual(groups[camera]?.map(a=>a.zoneId).sort(),[otherZone,zone].sort());
 assert.deepEqual(groups[camera]?.map(a=>a.terminalId).sort(),["AABBCCDDEEFF",otherTerminal].sort());
 assert.deepEqual(await loadIntegrationAssignments(f.admin,org,[camera],{env,nowMs:now}),{});
});
test("ignored zones cannot authorize PDV temporal capture",async()=>{
 const f=fixture();f.rows.camera_zones={camera_profile_id:profile,polygon:shape,zone_type:"ignore"};
 f.rows.pdv_temporal_gates={enabled:true};
 assert.deepEqual(await loadIntegrationAssignmentGroups(f.admin,org,[camera],{env:{...f.env,PDV_TEMPORAL_API_ENABLED:"true"},nowMs:now}),{});
});

// Checkout/POS capture consent is separate from the store entrance/closing camera opt-in.
test("checkout PDV zones remain authorized without opening/closing camera opt-in",async()=>{
 const f=fixture();
 f.rows.cameras={id:camera,pairing_status:"paired",operational_access_enabled:false};
 f.rows.pdv_temporal_gates={enabled:true};
 const env={...f.env,PDV_TEMPORAL_API_ENABLED:"true"};
 const assigned=await loadIntegrationAssignmentGroups(f.admin,org,[camera],{env,nowMs:now});
 assert.equal(assigned[camera]?.length,1);
 f.rows.cameras={id:camera,pairing_status:"unpaired",operational_access_enabled:false};
 assert.deepEqual(await loadIntegrationAssignmentGroups(f.admin,org,[camera],{env,nowMs:now}),{});
});
