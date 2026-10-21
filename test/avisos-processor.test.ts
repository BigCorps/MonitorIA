import test from "node:test";
import assert from "node:assert/strict";
import { processAvisoOnce, enqueueAvisoCandidate } from "../src/avisos/processor";
import { selectAvisoOrganization } from "../src/avisos/active-organization";
import { createPushHandlers, PUSH_DEVICE_COOKIE, pushExternalId } from "../src/avisos/push-server";
import { pushAppForOrigin } from "../src/avisos/push-config";
const id="11111111-1111-4111-8111-111111111111",token="22222222-2222-4222-8222-222222222222";
const context={cameraId:null,organizationId:id,ruleId:id,alertCode:"restricted_access",observedAt:"2026-10-15T12:00:00Z",consentReference:id};
const claim={dispatchId:id,claimToken:token,channel:"sms",receiptId:id};
function dbFixture(options:{begin?:unknown;failReconcile?:boolean;claim?:unknown}={}){
 const calls:{name:string;args?:Record<string,unknown>}[]=[];
 return {calls,db:{async rpc(name:string,args?:Record<string,unknown>){calls.push({name,args});return {data:name==="aviso_claim"?(options.claim??claim):name==="aviso_begin_send"?("begin" in options?options.begin:{...claim,...context,destination:"5511999999999",appId:null,origin:null,idempotencyKey:id}):{},error:options.failReconcile&&name==="aviso_reconcile"?Error("synthetic-offline"):null};}}};
}
test("worker OFF makes zero DB/provider calls",async()=>{
 const f=dbFixture();assert.deepEqual(await processAvisoOnce({db:f.db,gates:{worker:false,delivery:true},transports:{}}),{status:"off"});assert.equal(f.calls.length,0);
});
test("accepted once, stable idempotency and no free text in provider contract",async()=>{
 const f=dbFixture();let count=0;
 const result=await processAvisoOnce({db:f.db,gates:{worker:true,delivery:true},transports:{sms:{send:async permit=>{count++;assert.equal(permit.idempotencyKey,id);assert.equal(Object.isFrozen(permit),true);assert.equal("summary" in permit,false);return {outcome:"accepted",receipt:"synthetic-ack"};}}}});
 assert.equal(result.status,"accepted");assert.equal(count,1);assert.equal(f.calls.at(-1)?.args?.p_receipt,"synthetic-ack");
});
test("offline, timeout and malformed ACK stay unknown, without retry/release",async()=>{
 for(const kind of ["offline","timeout","invalid"]){
  const f=dbFixture();let count=0;
  const r=await processAvisoOnce({db:f.db,gates:{worker:true,delivery:true},timeoutMs:5,transports:{sms:{send:async()=>{count++;if(kind==="offline")throw Error("network");if(kind==="timeout")return new Promise(()=>{});return {outcome:"accepted",receipt:""};}}}});
  assert.equal(r.status,"unknown");assert.equal(count,1);assert.equal(f.calls.at(-1)?.args?.p_outcome,"unknown");
 }
});
test("reconciliation network error never retries provider",async()=>{
 const f=dbFixture({failReconcile:true});let count=0;
 await assert.rejects(processAvisoOnce({db:f.db,gates:{worker:true,delivery:true},transports:{sms:{send:async()=>{count++;return {outcome:"accepted",receipt:"ack"};}}}}),/database_unavailable/);assert.equal(count,1);
});
test("missing transport or cancelled permit proves no provider send",async()=>{
 for(const missing of [true,false]){
  const f=dbFixture({begin:null});let sent=0;
  const r=await processAvisoOnce({db:f.db,gates:{worker:true,delivery:true},transports:missing?{}:{sms:{send:async()=>{sent++;return {outcome:"unknown"};}}}});
  assert.equal(sent,0);assert.equal(r.status,missing?"transport_unavailable":"cancelled");assert.equal(f.calls.at(-1)?.name,"aviso_cancel_unsent");
 }
});
test("malformed/mismatched permit never invokes provider or invents rejection",async()=>{
 const f=dbFixture({begin:{...claim,...context,destination:"test",appId:null,origin:null,idempotencyKey:token}});let sent=0;
 const r=await processAvisoOnce({db:f.db,gates:{worker:true,delivery:true},transports:{sms:{send:async()=>{sent++;return {outcome:"rejected",receipt:"test-rejection"};}}}});assert.equal(sent,0);assert.equal(r.status,"unknown");
});
test("catalog rejects invented/mismatched AI events without database calls",async()=>{
 const f=dbFixture();await assert.rejects(enqueueAvisoCandidate(f.db,{ruleId:id,sourceId:id,recipientId:id,sourceKind:"operational",alertCode:"restricted_access"}),/kind_invalid/);assert.equal(f.calls.length,0);
});
test("explicit organization is verified; multi-membership has no first-row default",()=>{
 const members=[{organization_id:id},{organization_id:token}];assert.throws(()=>selectAvisoOrganization(members),/required/);
 assert.equal(selectAvisoOrganization(members,token),token);assert.throws(()=>selectAvisoOrganization(members,"33333333-3333-4333-8333-333333333333"),/invalid/);
});
test("durable confirm cannot report success on missing store, rollback or false receipt",async()=>{
 const origin="https://monitoria.cam",actor={userId:id,organizationId:id};const secret="synthetic-secret-at-least-thirty-two-characters";
 for(const kind of ["absent","rollback","false"]){
  const handlers=createPushHandlers({actor:async()=>actor,limit:async()=>true,env:{MONITORIA_WEB_PUSH_ENROLLMENT_ENABLED:"true",MONITORIA_PUSH_IDENTITY_SECRET:secret,ONESIGNAL_STANDARD_REST_API_KEY:"synthetic"},
   store:kind==="absent"?undefined:{call:async()=>{if(kind==="rollback")throw Error("rollback");return {persisted:false};}},
   fetchProvider:async()=>Response.json({identity:{external_id:pushExternalId(actor,pushAppForOrigin(origin)!,id,secret)},subscriptions:[{id:token,enabled:true,type:"ChromePush"}]})});
  const r=await handlers.POST(new Request(origin+"/api/avisos/push",{method:"POST",headers:{origin,cookie:PUSH_DEVICE_COOKIE+"="+id},body:JSON.stringify({action:"confirm",subscriptionId:token,generation:1})}));assert.equal(r.status,503);assert.notEqual((await r.json()).persisted,true);
 }
});

test("Push permit supports several subscriptions but still reconciles only one dispatch",async()=>{
 const second="22222222-2222-4222-8222-222222222222";
 const f=dbFixture({claim:{...claim,channel:"push"},begin:{...claim,...context,channel:"push",destination:id,
   pushDestinations:[id,second],appId:"1cb0d906-83af-45b4-9763-38e4cc01cf4e",
   origin:"https://monitoria.cam",idempotencyKey:id}});
 let sent=0;
 const result=await processAvisoOnce({db:f.db,gates:{worker:true,delivery:true},transports:{
  push:{send:async p=>{sent++;assert.deepEqual(p.pushDestinations,[id,second]);return {outcome:"accepted",receipt:"one-provider-receipt"};}}
 }});
 assert.equal(result.status,"accepted");
 assert.equal(sent,1);
 assert.equal(f.calls.filter(c=>c.name==="aviso_reconcile").length,1);
});
test("Malformed Push fanout fails closed without calling provider",async()=>{
 const f=dbFixture({claim:{...claim,channel:"push"},begin:{...claim,...context,channel:"push",destination:id,
  pushDestinations:[id,"invalid"],appId:"1cb0d906-83af-45b4-9763-38e4cc01cf4e",
  origin:"https://monitoria.cam",idempotencyKey:id}});
 let sent=0;
 const result=await processAvisoOnce({db:f.db,gates:{worker:true,delivery:true},transports:{
  push:{send:async()=>{sent++;return {outcome:"accepted",receipt:"should-not-send"};}}
 }});
 assert.equal(result.status,"unknown");assert.equal(sent,0);
});
