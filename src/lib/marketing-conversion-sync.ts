import "server-only";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/src/lib/supabase/admin";

type Channel = "crm" | "meta";
type Entry = {
 id:string;event_key:string;event_name:string;source_kind:string;source_id:string;
 organization_id:string|null;occurred_at:string;amount_cents:number|null;
 crm_status:string;meta_status:string;crm_attempts:number;meta_attempts:number;
};
type LeadInfo = {email:string;name:string;company:string;phone:string|null;
 source:string;consent:boolean;fbp:string|null;fbc:string|null;extra:Record<string,unknown>};
const MAX_ATTEMPTS=8;
const RETRY_MINUTES=10;

function isActive(){
 return process.env.VERCEL_ENV === "production" && process.env.MONITORIA_MARKETING_SYNC_ENABLED === "true";
}
function crmConfigured(){
 const url=process.env.MONITORIA_GROWX_CRM_ENDPOINT?.trim();
 const token=process.env.MONITORIA_GROWX_CRM_TOKEN?.trim();
 if(!url || !token) return false;
 try{
  const target=new URL(url);
  return target.protocol==="https:" && !target.username && !target.password
   && !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|::1|\[::1\])/i.test(target.hostname);
 }catch{return false;}
}
function metaConfigured(){
 return process.env.MONITORIA_META_CAPI_ENABLED==="true" &&
  Boolean(process.env.META_CAPI_ACCESS_TOKEN && process.env.META_CAPI_PIXEL_ID &&
   process.env.META_CAPI_PIXEL_ID===(process.env.NEXT_PUBLIC_META_PIXEL_ID||"2531880573994524") &&
   /^v\d{1,2}\.\d{1,2}$/.test(process.env.META_GRAPH_API_VERSION||""));
}
export function marketingIntegrationStatus(){
 return { enabled:isActive(), crmConfigured:crmConfigured(), metaConfigured:metaConfigured() };
}
const hash=(value:string)=>createHash("sha256").update(value.trim().toLowerCase()).digest("hex");

async function leadFromEvent(admin:ReturnType<typeof createAdminClient>,row:Entry):Promise<LeadInfo|null>{
 if(row.source_kind==="standard_lead"){
  const {data}=await admin.from("marketing_lead_qualifications")
   .select("lead_name,lead_email,company_name,whatsapp,grade,answers,utm_source,utm_medium,utm_campaign,utm_content,measurement_consent,fbp,fbc")
   .eq("id",row.source_id).maybeSingle();
  if(!data)return null;
  return {email:data.lead_email,name:data.lead_name,company:data.company_name,
   phone:data.whatsapp,source:"standard",consent:data.measurement_consent===true,
   fbp:data.fbp||null,fbc:data.fbc||null,
   extra:{grade:data.grade,answers:data.answers,
    utm_source:data.utm_source,utm_medium:data.utm_medium,utm_campaign:data.utm_campaign,utm_content:data.utm_content}};
 }
 if(row.source_kind==="vip_lead"){
  const {data}=await admin.from("vip_lead_requests")
   .select("lead_name,lead_email,company_name,phone,project_kind,expected_camera_count,acquisition")
   .eq("id",row.source_id).maybeSingle();
  if(!data)return null;
  return {email:data.lead_email,name:data.lead_name,company:data.company_name,
   phone:data.phone,source:"vip",consent:data.acquisition?.measurementConsent===true,fbp:null,fbc:null,
   extra:{project_kind:data.project_kind,expected_camera_count:data.expected_camera_count,
    acquisition:data.acquisition||{}}};
 }
 if(!row.organization_id)return null;
 const {data:attr}=await admin.from("marketing_attribution_links")
  .select("source,lead_id,vip_lead_id,measurement_consent").eq("organization_id",row.organization_id).maybeSingle();
 if(!attr)return null;
 const source:Entry={...row,source_kind:attr.source==="vip"?"vip_lead":"standard_lead",
  source_id:attr.source==="vip"?attr.vip_lead_id:attr.lead_id};
 const lead=await leadFromEvent(admin,source);
 if(!lead)return null;
 return {...lead,consent:attr.measurement_consent===true && lead.consent};
}

async function saleDetail(admin:ReturnType<typeof createAdminClient>,row:Entry){
 if(row.source_kind!=="invoice")return null;
 const {data}=await admin.from("billing_invoices").select(
  "id,organization_id,invoice_number,status,total_cents,currency,paid_at,created_at,service_period_start,service_period_end")
  .eq("id",row.source_id).maybeSingle();
 if(!data)return null;
 const [{data:card},{data:pix}]=await Promise.all([
  admin.from("billing_card_payments").select("status,provider_status")
   .eq("invoice_id",row.source_id).order("created_at",{ascending:false}).limit(1).maybeSingle(),
  admin.from("billing_pix_payments").select("status,bank_status")
   .eq("invoice_id",row.source_id).order("created_at",{ascending:false}).limit(1).maybeSingle()
 ]);
 return {...data,payment_method:card?.status==="paid"?"card":pix?.status==="paid"?"pix":"not_confirmed"};
}
async function deliverCrm(admin:ReturnType<typeof createAdminClient>,row:Entry){
 const lead=await leadFromEvent(admin,row);
 const invoice=await saleDetail(admin,row);
 let organizationContact:{name:string;email:string|null;company:string;whatsapp:null}|null=null;
 if(!lead && row.organization_id){
  const [{data:org},{data:profile}]=await Promise.all([
   admin.from("organizations").select("name").eq("id",row.organization_id).maybeSingle(),
   admin.from("organization_profiles").select("contact_email").eq("organization_id",row.organization_id).maybeSingle(),
  ]);
  if(org)organizationContact={name:String(org.name),email:profile?.contact_email||null,
   company:String(org.name),whatsapp:null};
 }
 // Revenue is never inferred from leads, trials, pending invoices or projections.
 const gross= row.event_name==="Purchase" && invoice?.status==="paid" ?
  invoice.total_cents : null;
 const event={
  schema_version:"monitoria.crm.v1",idempotency_key:row.event_key,
  crm_record_key:invoice?"monitoria:invoice:"+invoice.id:"monitoria:"+row.source_kind+":"+row.source_id,
  type:row.event_name,occurred_at:row.occurred_at,
  source_reference:{kind:row.source_kind,id:row.source_id},
  organization_id:row.organization_id,
  attribution:lead?{source:lead.source,details:lead.extra}: {source:"unattributed"},
  contact:lead?{name:lead.name,email:lead.email,whatsapp:lead.phone,company:lead.company}:organizationContact,
  financial:{invoice:invoice?{id:invoice.id,number:invoice.invoice_number,status:invoice.status,
    currency:invoice.currency,amount_cents:invoice.total_cents,paid_at:invoice.paid_at,
    service_period_start:invoice.service_period_start,service_period_end:invoice.service_period_end,
    payment_method:invoice.payment_method}:null,
    confirmed_gross_cents:gross,
    // InvoiceIssued is a billing fact, not proof of a contract or payment.
    count_as_confirmed_sale:gross!==null},
 };
 const res=await fetch(process.env.MONITORIA_GROWX_CRM_ENDPOINT!,{
  method:"POST",headers:{"Content-Type":"application/json",
   Authorization:"Bearer "+process.env.MONITORIA_GROWX_CRM_TOKEN!,
   "Idempotency-Key":row.event_key},
  body:JSON.stringify(event),signal:AbortSignal.timeout(12000),cache:"no-store"});
 if(!res.ok)throw Error("crm_http_"+res.status);
}

async function deliverMeta(admin:ReturnType<typeof createAdminClient>,row:Entry):
 Promise<"sent"|"skipped">{
 if(!["Lead","StartTrial","Purchase"].includes(row.event_name))return "skipped";
 const lead=await leadFromEvent(admin,row);
 // Consent from the actual lead, tied to a verified organization. No consent: no CAPI.
 if(!lead?.consent || !lead.email)return "skipped";
 const eventId=row.event_name==="Lead"?"lead:"+row.source_kind+":"+row.source_id:
  row.event_name==="StartTrial"?"trial:"+row.source_id:"purchase:"+row.source_id;
 const user_data:Record<string,unknown>={em:[hash(lead.email)]};
 if(lead.fbc)user_data.fbc=lead.fbc;
 if(lead.fbp)user_data.fbp=lead.fbp;
 const evt:Record<string,unknown>={
  event_name:row.event_name,event_id:eventId,
  event_time:Math.floor(Date.parse(row.occurred_at)/1000),action_source:"website",
  event_source_url:row.source_kind==="vip_lead"?"https://vip.monitoria.cam/":"https://monitoria.cam/",
  user_data,custom_data:{currency:"BRL",content_name:"MonitorIA",
   ...(row.event_name==="Purchase"&&row.amount_cents!==null?{value:row.amount_cents/100,order_id:row.source_id}:{})}
 };
 // Meta rejects events older than seven days. Never backfill stale conversions.
 if(Date.now()-Date.parse(row.occurred_at)>6*86400_000)return "skipped";
 const version=process.env.META_GRAPH_API_VERSION!;
 const pixel=encodeURIComponent(process.env.META_CAPI_PIXEL_ID!);
 const url="https://graph.facebook.com/"+version+"/"+pixel+"/events";
 const testCode=process.env.META_CAPI_TEST_EVENT_CODE?.trim();
 const res=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},
  body:JSON.stringify({data:[evt],access_token:process.env.META_CAPI_ACCESS_TOKEN,
   ...(testCode?{test_event_code:testCode}:{})}),cache:"no-store",signal:AbortSignal.timeout(12000)});
 if(!res.ok)throw Error("meta_http_"+res.status);
 const body=await res.json() as {events_received?:number;error?:unknown};
 if(body.error || (body.events_received??0)<1)throw Error("meta_not_accepted");
 return "sent";
}

async function runChannel(admin:ReturnType<typeof createAdminClient>,channel:Channel){
 const state=channel+"_status",tries=channel+"_attempts",claim=channel+"_claimed_at";
 const stale=new Date(Date.now()-RETRY_MINUTES*60000).toISOString();
 const {data,error}=await admin.from("marketing_conversion_outbox")
  .select("id,event_key,event_name,source_kind,source_id,organization_id,occurred_at,amount_cents,crm_status,meta_status,crm_attempts,meta_attempts")
  .or(state+".eq.pending,"+state+".eq.failed,and("+state+".eq.sending,"+claim+".lt."+stale+")")
  .order("created_at",{ascending:true}).limit(10);
 if(error)throw Error("marketing_queue_select_failed");
 let sent=0,failed=0,skipped=0;
 for(const row of (data||[]) as Entry[]){
  const attempts=Number(row[tries as keyof Entry])||0;
  if(attempts>=MAX_ATTEMPTS){skipped++;continue;}
  const {data:claimed,error:claimErr}=await admin.from("marketing_conversion_outbox")
   .update({[state]:"sending",[tries]:attempts+1,[claim]:new Date().toISOString()})
   .eq("id",row.id).eq(state,row[state as keyof Entry]).eq(tries,attempts)
   .select("id").maybeSingle();
  if(claimErr||!claimed)continue;
  try{
   const result=channel==="meta"?await deliverMeta(admin,row):(await deliverCrm(admin,row),"sent");
   const isSkipped=result==="skipped";
   const {error:markError}=await admin.from("marketing_conversion_outbox").update({
    [state]:isSkipped?"skipped":"sent",
    [channel+"_sent_at"]:isSkipped?null:new Date().toISOString(),
    [channel+"_last_error"]:null,
   }).eq("id",row.id).eq(state,"sending");
   if(markError)throw Error("marketing_queue_mark_failed");
   if(isSkipped)skipped++;else sent++;
  }catch(err){
   failed++;
   const reason=err instanceof Error?err.message:"delivery_failed";
   await admin.from("marketing_conversion_outbox").update({
    [state]:"failed",[channel+"_last_error"]:reason.slice(0,120),
   }).eq("id",row.id).eq(state,"sending");
   console.error("marketing_"+channel+"_failed",reason,row.event_key);
  }
 }
 return {sent,failed,skipped};
}
/** Called only by authenticated internal cron; both transports are OFF until explicitly connected. */
export async function processMarketingSync(){
 const status=marketingIntegrationStatus();
 if(!status.enabled)return {status,crm:null,meta:null};
 const admin=createAdminClient();
 const crm=status.crmConfigured?await runChannel(admin,"crm"):null;
 const meta=status.metaConfigured?await runChannel(admin,"meta"):null;
 return {status,crm,meta};
}
