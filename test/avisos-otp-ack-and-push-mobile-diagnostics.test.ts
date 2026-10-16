import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyOtpSmsResponse } from "../src/avisos/otp-sms-response";
import { nativePushState } from "../src/avisos/push-browser";

const response=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json"}});

test("APIBrasil OTP needs documented receipt; HTTP 200 by itself does not prove delivery",async()=>{
 assert.equal(await classifyOtpSmsResponse(response({error:false,response:{data:{id:"s123",status:"processed"}}})),"accepted");
 assert.equal(await classifyOtpSmsResponse(response({error:false,data:{id:"legacy123"}})),"accepted");
 assert.equal(await classifyOtpSmsResponse(response({error:false,response:{data:{status:"pending",id:"s123"}}})),"unconfirmed");
 assert.equal(await classifyOtpSmsResponse(response({error:false})),"unconfirmed");
 assert.equal(await classifyOtpSmsResponse(response({error:true,message:"operation failed"})),"rejected");
 assert.equal(await classifyOtpSmsResponse(response({error:false,response:{data:{id:"",status:"processed"}}})),"unconfirmed");
 assert.equal(await classifyOtpSmsResponse(response({error:false},401)),"rejected");
 assert.equal(await classifyOtpSmsResponse(response({},503)),"unconfirmed");
 assert.equal(await classifyOtpSmsResponse(null),"unconfirmed");
 assert.equal(await classifyOtpSmsResponse(new Response("unparseable",{status:200})),"unconfirmed");
});

test("Mobile OneSignal diagnostic classifies scoped worker and subscription read-only",async()=>{
 const origin="https://vip.monitoria.cam";
 const mk=(scope?:string,sub?:object|null)=>({getRegistration:async()=>scope?{scope,pushManager:{getSubscription:async()=>sub??null}}:undefined} as unknown as Pick<ServiceWorkerContainer,"getRegistration">);
 assert.equal(await nativePushState(mk(),origin),"worker_missing");
 assert.equal(await nativePushState(mk(origin+"/",{endpoint:"do-not-read-root"}),origin),"worker_missing");
 assert.equal(await nativePushState(mk(origin+"/onesignal/"),origin),"subscription_missing");
 assert.equal(await nativePushState(mk(origin+"/onesignal/",{endpoint:"synthetic"}),origin),"subscribed");
 assert.equal(await nativePushState({getRegistration:async()=>{throw Error("unavailable")}} as unknown as Pick<ServiceWorkerContainer,"getRegistration">,origin),"worker_query_failed");
});

test("Mobile diagnostics and SMS receipt logging never expose phone, OTP or OneSignal tokens",()=>{
 const sms=readFileSync("src/avisos/phone-enrollment.ts","utf8");
 const route=readFileSync("app/api/avisos/push-native-diagnostic/route.ts","utf8");
 const browser=readFileSync("src/avisos/push-browser.ts","utf8");
 const panel=readFileSync("app/dashboard/avisos/phone-panel.tsx","utf8");
 assert.ok(sms.includes('classifyOtpSmsResponse(response)'));
 assert.ok(sms.includes('delivery,'));
 assert.ok(sms.includes('httpStatus:response?.status??0'));
 assert.ok(!sms.includes('console.log(code)'));
 assert.ok(panel.includes('data.delivery==="rejected"'));
 assert.ok(panel.includes('data.delivery==="accepted"'));
 assert.ok(panel.includes('Não foi possível confirmar o envio do SMS'));
 assert.ok(route.includes('await requirePushActor(request)'));
 assert.ok(route.includes('z.enum(["worker_missing","subscription_missing","subscribed","worker_query_failed"])')); 
 assert.ok(route.includes("sdkTokenPresent:z.boolean().optional()"));
 assert.ok(route.includes("sdkOptedIn:z.boolean().optional()"));
 assert.ok(route.includes('variant:app.variant,...parsed.data')); 
 assert.ok(browser.includes("sdkTokenPresent:Boolean(sdk?.User.PushSubscription.token)"));
 assert.ok(!browser.includes("sdkToken: sdk?.User.PushSubscription.token"));
 assert.ok(!route.includes("console.log(request"));
 assert.ok(browser.includes('if (!nativeReady)'));
 assert.ok(browser.includes('reportPushNativeFailure'));
 assert.ok(!route.includes("PushSubscription.optOut"));
});
