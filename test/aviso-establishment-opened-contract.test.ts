import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getAvisoKind, AvisoRuleInput } from "../src/avisos/rule-catalog";
import { MonitoriaNotificationSchema, templateVariables } from "../src/avisos/gateway-notification-contract";
import { createOneSignalTransport } from "../src/avisos/transports";
const migration=readFileSync("supabase/migrations/20261018220257_aviso_establishment_opened_bridge.sql","utf8");
test("refresh patch preserves the installed definition and fails closed on drift",()=>{
 assert.ok(migration.includes("pg_get_functiondef('public.refresh_intelligent_alerts_v1()'::regprocedure)"));
 assert.ok(migration.includes("opening_refresh_patch_target_mismatch"));
 assert.ok(!migration.includes("create or replace function public.refresh_intelligent_alerts_v1()"));
});

test("opening has a distinct catalog and paid contract; no opening-late relabeling",async()=>{
 assert.equal(getAvisoKind("opening_late")?.label,"Abertura fora do horário");
 assert.equal(getAvisoKind("establishment_opened")?.label,"Loja abriu");
 for(const channel of ["push","whatsapp"] as const) {
  assert.equal(AvisoRuleInput.parse({name:"Loja abriu",alertCode:"establishment_opened",cameraId:"all",channel,cooldownMinutes:5,dailyLimit:3,monthlyCreditLimit:channel==="push"?0:10}).alertCode,"establishment_opened");
 }
 const payload=MonitoriaNotificationSchema.parse({...JSON.parse(readFileSync("test/fixtures/monitoria-avisos-v1.json","utf8")).message,alertCode:"establishment_opened"});
 assert.equal(templateVariables(payload).body[0],"Loja abriu");
 const id="11111111-1111-4111-8111-111111111111";
 let calls=0;
 const transport=createOneSignalTransport({approved:true,keyForApp:()=>"test-only",fetch:async(_url,opts)=>{
  calls++;const body=JSON.parse(String(opts?.body));assert.equal(body.contents.pt,"Loja abriu");assert.equal(body.idempotency_key,id);
  assert.equal(body.url,"https://monitoria.cam/avisos/e/"+id);return Response.json({id});
 }});
 assert.equal((await transport.send({dispatchId:id,claimToken:id,idempotencyKey:id,channel:"push",destination:id,receiptId:id,origin:"https://monitoria.cam",appId:"1cb0d906-83af-45b4-9763-38e4cc01cf4e",cameraId:id,organizationId:id,ruleId:id,alertCode:"establishment_opened",observedAt:"2026-10-18T22:00:00Z",consentReference:id},new AbortController().signal)).outcome,"accepted");
 assert.equal(calls,1);
});
