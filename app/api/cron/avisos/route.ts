import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { runAvisoBatch } from "@/src/avisos/worker";
import { createOneSignalTransport, createGatewayTransport } from "@/src/avisos/transports";
import { reconcileGatewayBatch } from "@/src/avisos/gateway-client";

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
 if(process.env.MONITORIA_AVISOS_WORKER_ENABLED!=="true" ||
    process.env.MONITORIA_AVISOS_DELIVERY_ENABLED!=="true")
  return response({ok:true,status:"off",processed:0});
 const admin=createAdminClient();
 // The private schema is not exposed over PostgREST: read only an
 // authenticated service_role RPC returning coarse operational booleans.
 const {data:raw,error:readError}=await admin.rpc("aviso_pilot_worker_state");
 const status=raw && typeof raw==="object" && !Array.isArray(raw)?raw as Record<string,unknown>:null;
 if(readError || !status || status.deliveryEnabled!==true ||
    Number(status.globalDailyLimit)<1 || Number(status.globalDailyLimit)>10 ||
    status.enabledPilotCount!==1)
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
  // Claims, provider dispatch, reserve/complete/release are serialized and
  // idempotent by the existing database procedures. No fake "delivered" status.
  const result=await runAvisoBatch({db,enabled:true,delivery:true,transports,limit:3});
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
