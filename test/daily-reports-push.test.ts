import test from "node:test";
import assert from "node:assert/strict";
import {sendDailyReportPush,type DailyPushPermit} from "../src/daily-reports/push";
import {appConfig} from "../src/lib/app-config";
const id="12345678-1234-4234-8234-123456789abc",sub="22345678-1234-4234-8234-123456789abc";
const permit:DailyPushPermit={organizationId:id,date:"2026-11-26",origin:appConfig.url,
 appId:"1cb0d906-83af-45b4-9763-38e4cc01cf4e",subscriptions:[sub],idempotencyKey:id,pdv:true};
test("push uses exact app, authorized devices, stable idempotency and absolute day",async()=>{
 let body:any;
 const r=await sendDailyReportPush(permit,{approved:true,keyForApp:()=>"fixture",fetch:async(url,init)=>{
  assert.equal(url,"https://api.onesignal.com/notifications");
  body=JSON.parse(String(init?.body));return Response.json({id});
 }});
 assert.equal(r.state,"accepted");assert.equal(body.app_id,permit.appId);
 assert.deepEqual(body.include_subscription_ids,[sub]);assert.equal(body.idempotency_key,id);
 assert.equal(body.headings.pt,"Seu relatório de vendas está pronto!");
 assert.equal(new URL(body.url).searchParams.get("date"),permit.date);
 assert.equal(new URL(body.url).searchParams.get("org"),id);
 assert.equal(body.included_segments,undefined);
});
test("no send without approval or matching app; ambiguous timeout not accepted",async()=>{
 let calls=0;
 const fetcher:typeof fetch=async()=>{calls++;throw new Error("timeout");};
 const deps={approved:true,keyForApp:()=>"fixture",fetch:fetcher};
 assert.equal((await sendDailyReportPush(permit,{...deps,approved:false})).state,"rejected");
 assert.equal((await sendDailyReportPush({...permit,appId:id},deps)).state,"rejected");
 assert.equal((await sendDailyReportPush({...permit,subscriptions:[sub,sub]},deps)).state,"rejected");
 assert.equal(calls,0);
 assert.equal((await sendDailyReportPush(permit,deps)).state,"unknown");assert.equal(calls,1);
});

test("Protect-only report links stay in the authorized preview while OneSignal keeps its usual app",async()=>{
 const deps={approved:true,keyForApp:()=>"fixture",fetch:async(_url:URL|RequestInfo,init?:RequestInit)=>{
  const body=JSON.parse(String(init?.body));
  assert.equal(body.app_id,permit.appId);
  assert.equal(body.headings.pt,"Seu relatório do Protect está pronto!");
  assert.equal(new URL(body.url).origin,"https://monitoria-protect-qa-ithiels-projects.vercel.app");
  return Response.json({id});
 }};
 assert.equal((await sendDailyReportPush({...permit,pdv:false,protectOnly:true,linkOrigin:"https://unrelated.vercel.app"},deps)).state,"rejected");
 assert.equal((await sendDailyReportPush({...permit,pdv:false,protectOnly:true,linkOrigin:"https://monitoria-protect-qa-ithiels-projects.vercel.app"},deps)).state,"accepted");
});
