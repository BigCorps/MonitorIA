import "server-only";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadOrganizationDailyReport} from "./data";
import {pushAppForOrigin} from "@/src/avisos/push-config";
import {sendDailyReportPush,type DailyPushResult} from "./push";
import {protectAlertPreviewOrg,protectPreviewLinkOrigin} from "@/src/protect/alerts";
import {protectInstallationEnabled} from "@/src/protect/installation";
type Generation={id:string;token:string;organizationId:string;name:string;date:string;timezone:string};
type Binding={app_id:string;origin:string;subscription_id:string;external_alias:string};
type Delivery={reportId:string;userId:string;organizationId:string;token:string;idempotencyKey:string;date:string;origin:string;pdv:boolean;protectOnly?:boolean;bindings:Binding[]};
const keyForApp=(id:string)=>id==="1cb0d906-83af-45b4-9763-38e4cc01cf4e"?process.env.ONESIGNAL_STANDARD_REST_API_KEY:id==="6857c8d2-8ed4-407c-962c-5ed295cebddd"?process.env.ONESIGNAL_VIP_REST_API_KEY:undefined;
export async function runDailyReportCycle(release?: { organizationId: string; testUserId?: string }){
 if(process.env.MONITORIA_DAILY_REPORTS_ENABLED!=="true")return;
 const admin=createAdminClient();
 const protectOrg=protectInstallationEnabled()?(release?.organizationId??protectAlertPreviewOrg()):null;
 if(release&&!protectOrg)return;
 if(process.env.VERCEL_ENV!=="production"&&process.env.MONITORIA_PROTECT_ALERTS_PREVIEW==="true"&&!protectOrg)return;
 await generateReport(admin,protectOrg);
 // Automatic delivery is independently OFF until approved. No test send to
 // a customer as a side effect of generating or opening a report.
 const automatic=!protectOrg&&process.env.MONITORIA_DAILY_REPORT_PUSH_ENABLED==="true";
 const testUser=release?release.testUserId:process.env.MONITORIA_DAILY_REPORT_TEST_USER_ID?.trim();
 const testOrg=release?release.organizationId:process.env.MONITORIA_DAILY_REPORT_TEST_ORGANIZATION_ID?.trim();
 if(process.env.MONITORIA_AVISOS_PROVIDER_PUSH_APPROVED!=="true"||(!automatic&&!testUser))return;
 if(protectOrg&&(testOrg!==protectOrg||(!release&&!protectPreviewLinkOrigin(process.env))))return;
 if(!automatic&&(!testUser||!testOrg||!/^[0-9a-f-]{36}$/i.test(testUser)||!/^[0-9a-f-]{36}$/i.test(testOrg)))return;
 // Pilot mode is one explicit internal account, never a customer broadcast.
 const delivery=await admin.rpc(protectOrg?"protect_daily_report_claim_delivery":"daily_report_claim_delivery",{p_test_user:automatic?null:testUser,p_test_org:automatic?null:testOrg});
 if(delivery.error)throw Error("report_delivery_claim_failed");
 if(!delivery.data)return;
 await deliverReport(admin,delivery.data as Delivery,protectOrg&&!release?protectPreviewLinkOrigin(process.env)??undefined:undefined);
}

type Admin = ReturnType<typeof createAdminClient>;

async function generateReport(admin:Admin,protectOrg:string|null){
 const claim=protectOrg
  ?await admin.rpc("protect_daily_report_claim_run",{p_org:protectOrg})
  :await admin.rpc("daily_report_claim_run");
 if(claim.error)throw Error("report_claim_failed");
 if(claim.data){
  const job=claim.data as Generation;
  const data=await loadOrganizationDailyReport({id:job.organizationId,name:job.name},{date:job.date},admin,protectOrg?"worker":undefined);
  if(data&&data.day.timezone===job.timezone&&(protectOrg?data.protect.sites.length:data.report)){
   const r=protectOrg?null:data.report, sites=data.protect.sites;
   const modules=[...(r?.conventionalCount?["conventional"]:[]),...(r?.fiscalConfigured?["pdv"]:[]),...(sites.length?["protect"]:[])];
   // Protect contributes counts only. Per-device rows remain under current authorization.
   const snapshot={operational:r?.operational,fiscal:r?.fiscal,eventComplete:r?.eventComplete,outside:r?.outside,
    ...(sites.length?{protect:sites.map(s=>({siteId:s.siteId,devices:s.devices,contact:s.contact,absences:s.absences,
      returns:s.returns,pending:s.pending,outageSeconds:s.outageSeconds,absenceSeconds:s.absenceSeconds,sent:s.sent}))}:{})};
   const cameraActivity=!!r&&(r.operational.totalEvents>0||!!r.fiscal?.totals.records||!!r.healthIncidents?.length||
     !!r.operatingSessions?.length||!!r.alertCount||!r.eventComplete||(r.fiscalConfigured&&r.fiscal?.sourceComplete!==true));
   const cameraComplete=!r||(r.eventComplete&&r.alertCount!==null&&r.operatingSessions!==null&&r.healthIncidents!==null&&
     (!r.fiscalConfigured||r.fiscal?.sourceComplete===true));
   const settled=await admin.rpc("daily_report_finish_run",{p_id:job.id,p_token:job.token,p_snapshot:snapshot,p_modules:modules,
    p_activity:cameraActivity||sites.some(s=>s.absences>0||s.returns>0||s.outageSeconds>0||s.pending>0||!s.contact),
    p_complete:cameraComplete&&!data.protect.failed&&sites.every(s=>s.contact)});
   if(settled.error||settled.data!==true)throw Error("report_finish_failed");
  }
 }
}

async function deliverReport(admin:Admin,d:Delivery,linkOrigin?:string){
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
    if(!confirm.error&&confirm.data===true)outcome=await sendDailyReportPush({organizationId:d.organizationId,date:d.date,origin:d.origin,appId:app.appId,subscriptions,idempotencyKey:d.idempotencyKey,pdv:d.pdv,protectOnly:d.protectOnly,linkOrigin},{approved:true,keyForApp});
   }
  }
 }catch{outcome={state:"unknown"};}
 const result=await admin.rpc("daily_report_finish_delivery",{p_report:d.reportId,p_user:d.userId,p_token:d.token,p_state:outcome.state,p_provider:outcome.state==="accepted"?outcome.providerId:null});
 if(result.error||result.data!==true)throw Error("report_delivery_finish_failed");
}

export async function runProtectGeneralDailyReports(){
 if(!protectInstallationEnabled()||process.env.MONITORIA_DAILY_REPORTS_ENABLED!=="true")return;
 const admin=createAdminClient();
 const {data:organizations,error:claim}=await admin.rpc("protect_report_work_organizations");
 if(claim||!Array.isArray(organizations))throw Error("report_organization_scope_unavailable");
 const generated=await Promise.allSettled(organizations.map(row=>generateReport(admin,row.organization_id)));
 const pruned=await admin.rpc("protect_prune_report_work");
 if(pruned.error)throw Error("report_cleanup_unavailable");
 if(process.env.MONITORIA_AVISOS_PROVIDER_PUSH_APPROVED==="true"&&process.env.MONITORIA_PROTECT_REPORT_PUSH_GENERAL_ENABLED==="true"){
  const {data:recipients,error}=await admin.rpc("protect_report_work_recipients");
  if(error||!Array.isArray(recipients))throw Error("report_recipient_scope_unavailable");
  const sent=await Promise.allSettled(recipients.map(async row=>{
   const delivery=await admin.rpc("protect_daily_report_claim_delivery",{p_test_user:row.user_id,p_test_org:row.organization_id});
   if(delivery.error)throw Error("report_delivery_claim_failed");
   if(delivery.data)await deliverReport(admin,delivery.data as Delivery);
  }));
  if(sent.some(result=>result.status==="rejected"))throw Error("report_delivery_batch_incomplete");
 }
 if(generated.some(result=>result.status==="rejected"))throw Error("report_generation_batch_incomplete");
}
