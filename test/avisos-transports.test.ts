import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createGatewayTransport,createOneSignalTransport,gatewayEnvelope } from "../src/avisos/transports";
import type {SendPermit} from "../src/avisos/processor";
import {runAvisoBatch} from "../src/avisos/worker";
const id="11111111-1111-4111-8111-111111111111", app="1cb0d906-83af-45b4-9763-38e4cc01cf4e";
const permit:SendPermit={dispatchId:id,claimToken:id,idempotencyKey:id,channel:"push",destination:id,receiptId:id,origin:"https://monitoria.cam",appId:app,
 cameraId:null,organizationId:id,ruleId:id,alertCode:"restricted_access",observedAt:"2026-10-15T12:00:00Z",consentReference:id};
test("transport/worker defaults are OFF and never touch network/database",async()=>{
 let calls=0;const fetcher:typeof fetch=async()=>{calls++;throw Error("no-network");};
 assert.equal((await createOneSignalTransport({fetch:fetcher,keyForApp:()=>"synthetic"}).send(permit,new AbortController().signal)).outcome,"rejected");
 assert.equal((await createGatewayTransport({fetch:fetcher,secret:"synthetic"}).send({...permit,channel:"sms"},new AbortController().signal)).outcome,"rejected");
 await runAvisoBatch({db:{rpc:async()=>{calls++;throw Error("no-db");}},enabled:false,delivery:true,transports:{}});assert.equal(calls,0);
});
test("OneSignal sends fixed catalog text, private receipt link, exact app and stable key",async()=>{
 for(const [origin,appId] of [["https://monitoria.cam",app],["https://vip.monitoria.cam","6857c8d2-8ed4-407c-962c-5ed295cebddd"]]){
  const transport=createOneSignalTransport({approved:true,keyForApp:()=>"synthetic-only",fetch:async(url,options)=>{
   assert.equal(url,"https://api.onesignal.com/notifications");const body=JSON.parse(String(options?.body));
   assert.equal(body.app_id,appId);assert.equal(body.idempotency_key,id);assert.equal(body.url,origin+"/avisos/e/"+id);assert.equal(body.contents.pt,"Acesso a área restrita");
   assert.doesNotMatch(JSON.stringify(body),/camera-password|event-summary|55119|organizationId/);return Response.json({id});}});
  assert.equal((await transport.send({...permit,origin,appId},new AbortController().signal)).outcome,"accepted");
 }
});
test("OneSignal wrong origin never sends; uncertain responses never release",async()=>{
 let calls=0;const wrong=createOneSignalTransport({approved:true,keyForApp:()=>"synthetic",fetch:async()=>{calls++;throw Error("should-not-send");}});
 assert.equal((await wrong.send({...permit,origin:"https://evil.invalid"},new AbortController().signal)).outcome,"rejected");assert.equal(calls,0);
 for(const status of [200,409,429,500]){
  const t=createOneSignalTransport({approved:true,keyForApp:()=>"synthetic",fetch:async()=>Response.json({errors:["synthetic"]},{status})});
  assert.equal((await t.send(permit,new AbortController().signal)).outcome,"unknown");
 }
});
test("gateway matches PR64 HMAC/raw byte contract and does not forward free text",()=>{
 const secret="synthetic-only-secret-over-thirty-two-characters",p={...permit,channel:"whatsapp" as const,destination:"5511999999999"};
 const e=gatewayEnvelope(p,secret,1792065600000);const body=JSON.parse(e.body);
 assert.equal(body.messageId,id);assert.equal(body.alertCode,"restricted_access");assert.equal(body.cameraId,null);assert.ok(Buffer.byteLength(e.body)<2500);
 assert.equal(e.headers["x-monitoria-signature"],createHmac("sha256",secret).update("monitoria-request-v1\nPOST\n/api/internal/monitoria-avisos\n"+e.headers["x-monitoria-timestamp"]+"\n"+id+"\n").update(e.body).digest("hex"));
 assert.throws(()=>gatewayEnvelope({...p,alertCode:"invented"},secret),/Invalid enum|gateway_permit_invalid/);
});
test("gateway cannot POST without durable storage even if transport approval is supplied",async()=>{
 let calls=0;const t=createGatewayTransport({approved:true,secret:"synthetic-only-secret-over-thirty-two-characters",fetch:async()=>{calls++;throw Error("forbidden");}});
 assert.equal((await t.send({...permit,channel:"sms",destination:"5511999999999"},new AbortController().signal)).outcome,"unknown");assert.equal(calls,0);
});

test("OneSignal Push fans out once to all verified device subscriptions without paid credits",async()=>{
 const second="22222222-2222-4222-8222-222222222222",third="33333333-3333-4333-8333-333333333333";
 let calls=0;
 const provider=createOneSignalTransport({approved:true,keyForApp:()=>"synthetic",fetch:async(_,options)=>{
  calls++;
  const payload=JSON.parse(String(options?.body));
  assert.deepEqual(payload.include_subscription_ids,[id,second,third]);
  assert.equal(payload.idempotency_key,id);
  assert.equal(payload.app_id,app);
  assert.equal("include_aliases" in payload,false);
  assert.equal("include_phone_numbers" in payload,false);
  return Response.json({id});
 }});
 const outcome=await provider.send({...permit,pushDestinations:[id,second,third]},new AbortController().signal);
 assert.equal(outcome.outcome,"accepted");
 assert.equal(calls,1);
});
test("OneSignal fail-closed rejects forged, duplicate or excessive subscription fanout",async()=>{
 let sends=0;
 const provider=createOneSignalTransport({approved:true,keyForApp:()=>"synthetic",fetch:async()=>{
  sends++;throw Error("never-send");
 }});
 const second="22222222-2222-4222-8222-222222222222";
 const invalid=[
  {...permit,pushDestinations:[second]},
  {...permit,pushDestinations:[id,id]},
  {...permit,pushDestinations:[id,"not-an-id"]},
  {...permit,pushDestinations:Array.from({length:2001},()=>id)},
  {...permit,origin:"https://vip.monitoria.cam",pushDestinations:[id,second]},
 ];
 for(const p of invalid){
  const result=await provider.send(p,new AbortController().signal);
  assert.equal(result.outcome,"rejected");
 }
 assert.equal(sends,0);
});
