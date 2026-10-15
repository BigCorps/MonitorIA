import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createGatewayTransport,createOneSignalTransport,gatewayEnvelope } from "../src/avisos/transports";
import type {SendPermit} from "../src/avisos/processor";
import {runAvisoBatch} from "../src/avisos/worker";
const id="11111111-1111-4111-8111-111111111111", app="1cb0d906-83af-45b4-9763-38e4cc01cf4e";
const permit:SendPermit={dispatchId:id,idempotencyKey:id,channel:"push",destination:id,receiptId:id,origin:"https://monitoria.cam",appId:app,
 organizationId:id,ruleId:id,alertCode:"restricted_access",observedAt:"2026-10-15T12:00:00Z",consentReference:id};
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
 assert.equal(body.messageId,id);assert.equal(body.title,"Acesso a área restrita");assert.equal(body.cameraName,"Operação monitorada");assert.ok(Buffer.byteLength(e.body)<2500);
 assert.equal(e.headers["x-monitoria-signature"],createHmac("sha256",secret).update(e.headers["x-monitoria-timestamp"]+"\n"+id+"\n").update(e.body).digest("hex"));
 assert.throws(()=>gatewayEnvelope({...p,alertCode:"invented"},secret),/permit_invalid/);
});
test("gateway preserves current 503/409; unapproved/future success cannot debit",async()=>{
 for(const [status,error,expected] of [[503,"channel_disabled","rejected"],[409,"provider_dispatch_not_approved","rejected"],[200,"accepted","unknown"],[500,"failed","unknown"]] as const){
  let calls=0;const t=createGatewayTransport({approved:true,secret:"synthetic-only-secret-over-thirty-two-characters",fetch:async(url)=>{calls++;assert.equal(url,"https://www.minhai.app/api/internal/monitoria-avisos");return Response.json({error},{status});}});
  assert.equal((await t.send({...permit,channel:"sms",destination:"5511999999999"},new AbortController().signal)).outcome,expected);assert.equal(calls,1);
 }
});
