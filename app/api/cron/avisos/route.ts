import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { runAvisoBatch } from "@/src/avisos/worker";
import { createOneSignalTransport, createGatewayTransport } from "@/src/avisos/transports";
import { reconcileGatewayBatch } from "@/src/avisos/gateway-client";
import { runAdminPushTest } from "@/src/avisos/admin-push-test";
import { avisoPilotRuntimeAuthorized } from "@/src/avisos/worker-state";
import { syncPdvNoticeAuthorization } from "@/src/avisos/pdv-notice-authorization";

import { runProtectAlertCycle } from "@/src/protect/alert-worker";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;

const response=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"private, no-store"}});
/** Strictly cron-secret-authorized. No admin browser, customer or external POST
 * may trigger a send. Separate env, database, tenant, budget, rule and provider
 * gates must all pass. Default is OFF if any configuration is missing. */
export async function GET(request:NextRequest){
 const secret=process.env.CRON_SECRET?.trim();
 if(!secret || secret.length<16 ||
  request.headers.get("authorization")!==`Bearer ${secret}`)return response({ok:false,error:"unauthorized"},401);
 if(process.env.VERCEL_ENV!=="production" && process.env.MONITORIA_PROTECT_ALERTS_PREVIEW==="true") {
  try { return response({ok:true,...await runProtectAlertCycle()}); }
  catch { return response({ok:false,error:"protect_preview_worker_unavailable"},503); }
 }
 if(process.env.MONITORIA_VIP_MOSAIC_HEALTH_ENABLED==="true"){
  try {
   const health=await createAdminClient().rpc("evaluate_vip_mosaic_health");
   if(health.error)console.warn("vip_mosaic_health_unavailable",{category:"internal_failure"});
  }catch{console.warn("vip_mosaic_health_unavailable",{category:"internal_failure"});}
 }
 // PDV notices only: publish the server-environment authorization before
 // any scan or send. Failure is non-fatal for every other notice kind and
 // fail-closed for PDV ones (the previous snapshot simply expires).
 try{
  if(await syncPdvNoticeAuthorization(createAdminClient(),process.env)==="unavailable")
   console.warn("avisos_pdv_authorization_unavailable",{category:"internal_failure"});
 }catch{console.warn("avisos_pdv_authorization_unavailable",{category:"internal_failure"});}
 if(process.env.MONITORIA_AVISOS_WORKER_ENABLED!=="true" ||
    process.env.MONITORIA_AVISOS_DELIVERY_ENABLED!=="true")
  return response({ok:true,status:"off",processed:0});
 const admin=createAdminClient();
 // The private schema is not exposed over PostgREST: read only an
 // authenticated service_role RPC returning coarse operational booleans.
 const {data:raw,error:readError}=await admin.rpc("aviso_pilot_worker_state");
 const status=raw && typeof raw==="object" && !Array.isArray(raw)?raw as Record<string,unknown>:null;
 if(readError || !avisoPilotRuntimeAuthorized(status))
  return response({ok:false,error:"runtime_not_authorized"},503);
 const push=process.env.MONITORIA_AVISOS_PROVIDER_PUSH_APPROVED==="true";
 const paid=process.env.MONITORIA_AVISOS_PROVIDER_PAID_APPROVED==="true" && status.paidEnabled===true;
 if(status.paidEnabled===true && !paid)return response({ok:false,error:"paid_provider_not_approved"},503);
 if(!push && !paid)return response({ok:false,error:"providers_not_approved"},503);
 const hmac=process.env.MONITORIA_NOTIFICATIONS_HMAC_SECRET??"";
 // Never create a paid transport if the HMAC is not provisioned identically
 // on MonitorIA and minhAi.
 if(paid && hmac.length<32)return response({ok:false,error:"paid_gateway_unconfigured"},503);
 const db={rpc:async(name:string,args?:Record<string,unknown>)=>{
   const {data,error}=await admin.rpc(name,args);return {data,error};
 }};
 const transports={
  ...(push?{push:createOneSignalTransport({approved:true,keyForApp:id=>{
    if(id==="1cb0d906-83af-45b4-9763-38e4cc01cf4e")return process.env.ONESIGNAL_STANDARD_REST_API_KEY;
    if(id==="6857c8d2-8ed4-407c-962c-5ed295cebddd")return process.env.ONESIGNAL_VIP_REST_API_KEY;
    return undefined;
  }})}:{}),
  ...(paid?{
   sms:createGatewayTransport({approved:true,secret:hmac,db}),
   whatsapp:createGatewayTransport({approved:true,secret:hmac,db})
  }:{}),
 };
 try{
  if(push) {
   // Only a separately queued, operator-authorized request can send a test.
   // Failure here cannot interrupt normal Avisos processing.
   try {
    const test = await runAdminPushTest({db,keyForApp:id=>id==="6857c8d2-8ed4-407c-962c-5ed295cebddd"
     ?process.env.ONESIGNAL_VIP_REST_API_KEY:id==="1cb0d906-83af-45b4-9763-38e4cc01cf4e"?process.env.ONESIGNAL_STANDARD_REST_API_KEY:undefined});
    if(test.status!=="idle") {
     console.info("avisos_admin_push_test",test);
     // Leave the remaining function budget intact; normal work resumes next minute.
     return response({ok:true,status:"admin_push_test",processed:0,testStatus:test.status});
    }
   }catch{console.warn("avisos_admin_push_test_unavailable",{category:"internal_failure"});}
  }
  // Claims, provider dispatch, reserve/complete/release are serialized and
  // idempotent by the existing database procedures. No fake "delivered" status.
  const result=await runAvisoBatch({db,enabled:true,delivery:true,transports,limit:10});
  if(paid && process.env.MONITORIA_AVISOS_RECONCILE_ENABLED==="true")
   await reconcileGatewayBatch({db,enabled:true,secret:hmac,limit:3});
  console.info("avisos_pilot_worker_cycle",{status:result.status,processed:result.processed});
  return response({ok:true,...result});
 }catch{
  // Fail closed without leaking SQL, IDs, provider secrets or phone numbers.
  console.warn("avisos_pilot_worker_failed",{category:"internal_failure"});
  return response({ok:false,error:"worker_unavailable"},503);
 }
}

