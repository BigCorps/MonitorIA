import "server-only";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadOrganizationDailyReport} from "./data";
import {pushAppForOrigin} from "@/src/avisos/push-config";
import {sendDailyReportPush,type DailyPushResult} from "./push";
type Generation={id:string;token:string;organizationId:string;name:string;date:string;timezone:string};
type Binding={app_id:string;origin:string;subscription_id:string;external_alias:string};
type Delivery={reportId:string;userId:string;organizationId:string;token:string;idempotencyKey:string;date:string;origin:string;pdv:boolean;bindings:Binding[]};
const keyForApp=(id:string)=>id==="1cb0d906-83af-45b4-9763-38e4cc01cf4e"?process.env.ONESIGNAL_STANDARD_REST_API_KEY:id==="6857c8d2-8ed4-407c-962c-5ed295cebddd"?process.env.ONESIGNAL_VIP_REST_API_KEY:undefined;
export async function runDailyReportCycle(){
 if(process.env.MONITORIA_DAILY_REPORTS_ENABLED!=="true")return;
 const admin=createAdminClient();
 const claim=await admin.rpc("daily_report_claim_run");
 if(claim.error)throw Error("report_claim_failed");
 if(claim.data){
  const job=claim.data as Generation;
  const data=await loadOrganizationDailyReport({id:job.organizationId,name:job.name},{date:job.date},admin);
  if(data?.report&&data.day.timezone===job.timezone){
   const r=data.report,modules=[...(r.conventionalCount?["conventional"]:[]),...(r.fiscalConfigured?["pdv"]:[])];
   // Persist only aggregates; no evidence, customer names, session rows or media.
   const snapshot={operational:r.operational,fiscal:r.fiscal,eventComplete:r.eventComplete,outside:r.outside};
   const settled=await admin.rpc("daily_report_finish_run",{p_id:job.id,p_token:job.token,p_snapshot:snapshot,p_modules:modules,
    p_activity:r.operational.totalEvents>0||!!r.fiscal?.totals.records||!!r.healthIncidents?.length||!!r.operatingSessions?.length||!!r.alertCount||!r.eventComplete||(r.fiscalConfigured&&r.fiscal?.sourceComplete!==true),
    p_complete:r.eventComplete&&r.alertCount!==null&&r.operatingSessions!==null&&r.healthIncidents!==null&&(!r.fiscalConfigured||r.fiscal?.sourceComplete===true)});
   if(settled.error||settled.data!==true)throw Error("report_finish_failed");
  }
 }
 // Automatic delivery is independently OFF until approved. No test send to
 // a customer as a side effect of generating or opening a report.
 const automatic=process.env.MONITORIA_DAILY_REPORT_PUSH_ENABLED==="true";
 const testUser=process.env.MONITORIA_DAILY_REPORT_TEST_USER_ID?.trim();
 const testOrg=process.env.MONITORIA_DAILY_REPORT_TEST_ORGANIZATION_ID?.trim();
 if(process.env.MONITORIA_AVISOS_PROVIDER_PUSH_APPROVED!=="true"||(!automatic&&!testUser))return;
 if(!automatic&&(!testUser||!testOrg||!/^[0-9a-f-]{36}$/i.test(testUser)||!/^[0-9a-f-]{36}$/i.test(testOrg)))return;
 // Pilot mode is one explicit internal account, never a customer broadcast.
 const delivery=await admin.rpc("daily_report_claim_delivery",{p_test_user:automatic?null:testUser,p_test_org:automatic?null:testOrg});
 if(delivery.error)throw Error("report_delivery_claim_failed");
 if(!delivery.data)return;
 const d=delivery.data as Delivery;
 let outcome:DailyPushResult|{state:"cancelled"}={state:"cancelled"};
 try{
  const app=pushAppForOrigin(d.origin),secret=app?keyForApp(app.appId):null;
  if(app&&secret&&d.bindings.length<=20){
   const subscriptions:string[]=[];
   // Same provider proof as the existing admin push: do not address aliases
   // directly, and never assume a DB subscription is still native and enabled.
   const verified=await Promise.all(d.bindings.map(async b=>{
    if(b.origin!==app.origin||b.app_id!==app.appId)return null;
    const res=await fetch("https://api.onesignal.com/apps/"+app.appId+"/users/by/external_id/"+encodeURIComponent(b.external_alias),{
     headers:{Authorization:"Key "+secret,Accept:"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(5000)});
    if(!res.ok)return null;
    const u=await res.json() as {identity?:{external_id?:string};subscriptions?:{id?:string;enabled?:boolean;type?:string;token?:string}[]};
    const match=u.subscriptions?.find(s=>s.id===b.subscription_id);
    return u.identity?.external_id===b.external_alias&&match?.enabled===true&&!!match.token&&["ChromePush","FirefoxPush","SafariPush","SafariLegacyPush"].includes(match.type??"")?b.subscription_id:null;
   }));
   subscriptions.push(...new Set(verified.filter((v):v is string=>v!==null)));
   if(subscriptions.length){
    const confirm=await admin.rpc("daily_report_confirm_delivery",{p_report:d.reportId,p_user:d.userId,p_token:d.token,p_subscriptions:subscriptions});
    if(!confirm.error&&confirm.data===true)outcome=await sendDailyReportPush({organizationId:d.organizationId,date:d.date,origin:d.origin,appId:app.appId,subscriptions,idempotencyKey:d.idempotencyKey,pdv:d.pdv},{approved:true,keyForApp});
   }
  }
 }catch{outcome={state:"unknown"};}
 const result=await admin.rpc("daily_report_finish_delivery",{p_report:d.reportId,p_user:d.userId,p_token:d.token,p_state:outcome.state,p_provider:outcome.state==="accepted"?outcome.providerId:null});
 if(result.error||result.data!==true)throw Error("report_delivery_finish_failed");
}
