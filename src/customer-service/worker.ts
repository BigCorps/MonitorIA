import { createAdminClient } from "@/src/lib/supabase/admin";
import { refreshReports } from "./reports";
import { requestSchema, sendHour, signature } from "./policy";

export async function runCustomerService(){
 if(process.env.MONITORIA_CUSTOMER_SERVICE_ENABLED!=="true")return {enabled:false,processed:0};
 const db=createAdminClient(),started=Date.now();
 // Bounded batches; reports are idempotent. No AI inference.
 const prefs=await db.from("customer_service_preferences").select("organization_id").eq("deliveries_enabled",true).order("reports_checked_at",{ascending:true,nullsFirst:true}).limit(3);
 if(prefs.error)throw Error("customer_service_unavailable");
 for(const org of new Set((prefs.data??[]).map(p=>p.organization_id))){
  try{await refreshReports(db,org);}catch{/* One incomplete organization does not stop billing reminders. */}
  const updated=await db.from("customer_service_preferences").update({reports_checked_at:new Date().toISOString()}).eq("organization_id",org);
  if(updated.error)throw Error("customer_service_unavailable");
 }
 if(!sendHour())return {enabled:true,processed:0};
 const secret=process.env.MONITORIA_NOTIFICATIONS_HMAC_SECRET??"";
 if(secret.length<32)return {enabled:true,processed:0,blocked:"gateway_not_configured"};
 const prepared=await db.rpc("customer_service_prepare_notifications",{p_limit:100});
 if(prepared.error)throw Error("customer_service_unavailable");
 const pending=await db.from("customer_service_notifications").select("id,organization_id").eq("status","pending").lte("next_attempt_at",new Date().toISOString()).order("next_attempt_at").order("created_at").limit(20);
 if(pending.error)throw Error("customer_service_unavailable");
 let processed=0;
 for(const row of pending.data??[]){
  if(Date.now()-started>40000)break;
  // Fair scheduling for blocked templates/consents; only the gateway can mark an attempt as sending.
  const deferred=await db.from("customer_service_notifications").update({next_attempt_at:new Date(Date.now()+3600000).toISOString()}).eq("id",row.id).eq("status","pending");
  if(deferred.error)continue;
  const body=JSON.stringify(requestSchema.parse({version:"monitoria.customer-service.v1",id:row.id,organizationId:row.organization_id}));
  const timestamp=String(Math.floor(Date.now()/1000));
  try{
   const r=await fetch("https://www.minhai.app/api/internal/monitoria-customer-service",{method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000),headers:{"Content-Type":"application/json","x-monitoria-timestamp":timestamp,"x-monitoria-signature":signature(secret,timestamp,body)},body});
   const result=await r.json().catch(()=>null);
   const code=!r.ok?"gateway_unavailable":["template_pending","blocked","window_changed","outside_hours"].includes(result?.status)?result.status:null;
   if(code)await db.from("customer_service_notifications").update({outcome_code:code}).eq("id",row.id).eq("status","pending");
   processed++;
  }catch{ /* Gateway owns the durable attempt. Pending is safe to query again; sending/unknown are never replayed. */ }
 }
 return {enabled:true,processed};
}
