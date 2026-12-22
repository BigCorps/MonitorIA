import "server-only";
import {createClient} from "@/src/lib/supabase/server";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {requirePushActor} from "@/src/avisos/push-auth";
import {dateOnlyToIso,addDaysToDateOnly} from "@/src/lib/event-search-data";
import {loadPdvMonitoringSales,isPdvDifferenceCandidate,type PdvMonitoringSale} from "@/src/pdv-legal/monitoring-sales";
import {planPdvSaleClipParts,pdvSaleClipCompleteness} from "@/src/pdv-legal/sale-clip-plan";
import {aggregateReportEvents,aggregateReportSales,reportLocalDay,previousReportDay,type ReportSale} from "./aggregate";
import {isReportDate} from "./links";
import {activityBucketIndex,type ActivityPeriod} from "./rolling-period";
import {loadLocalPdvMonthlySales} from "@/src/lib/pdv-module-sales-data";
import {protectInstallationEnabled} from "@/src/protect/installation";
import {protectDailyReport} from "@/src/protect/report";
import {AVISO_KINDS} from "@/src/avisos/rule-catalog";
import {summarizePdvOperations,overlappingFiscalSales,type VisualQuality} from "@/src/pdv-legal/operational-intelligence";
import {interpretStoredSale,type SupplementaryReview} from "@/src/pdv-legal/supplementary-review";
import {pdvReceiptVisualEstimate} from "@/src/pdv-legal/sale-visual-comparison";
import {loadPdvProductIntelligence} from "@/src/pdv-legal/product-intelligence";
const DAY=86400_000, MAX_EVENTS=10000;
type Scope={site?:string;camera?:string;date?:string;org?:string;branch?:string;terminal?:string};
type Client=Awaited<ReturnType<typeof createClient>>;
type Clip={sale_id:string;branch_code:string;terminal_id:string;camera_id:string;zone_id:string;part_index:number;part_count:number;status:string;analysis_state:string;analysis_probable_items:number|null;analysis_counter_visible_items:number|null;analysis_count_limited:boolean|null;analysis_summary:string|null;analysis_movements:unknown;analysis_uncertain_tracks:number|null;requested_start_at:string;requested_end_at:string;expires_at:string};
function saleIdentity(s:PdvMonitoringSale){return decodeURIComponent(s.key.split(":").at(-1)??"");}
function key(branch:string,terminal:string,saleId:string){return JSON.stringify([branch,terminal,saleId]);}
function chunks<T>(items:T[],size:number){const result:T[][]=[];for(let i=0;i<items.length;i+=size)result.push(items.slice(i,i+size));return result;}
async function fiscalAnalysis(org:string,sales:PdvMonitoringSale[],now:string){
 const admin=createAdminClient(), clips=new Map<string,Clip[]>();let complete=true;
 const groups=new Map<string,PdvMonitoringSale[]>();
 for(const sale of sales){const k=JSON.stringify([sale.branchCode,sale.terminalId,sale.cameraId,sale.zoneId]);const a=groups.get(k)??[];a.push(sale);groups.set(k,a);}
 for(const group of groups.values()){
  const first=group[0]!;
  if(!first.zoneId){complete=false;continue;}
  for(const batch of chunks(group,100)){
   const res=await admin.from("pdv_sale_clips").select("sale_id,branch_code,terminal_id,camera_id,zone_id,part_index,part_count,status,analysis_state,analysis_probable_items,analysis_counter_visible_items,analysis_count_limited,analysis_summary,analysis_movements,analysis_uncertain_tracks,requested_start_at,requested_end_at,expires_at")
    .eq("organization_id",org).eq("branch_code",first.branchCode).eq("terminal_id",first.terminalId).eq("camera_id",first.cameraId).eq("zone_id",first.zoneId)
    .is("local_module_id",null).in("sale_id",batch.map(saleIdentity)).gt("expires_at",now).limit(801);
   if(res.error||!res.data||res.data.length>=801){complete=false;continue;}
   for(const row of res.data as Clip[]){const k=key(row.branch_code,row.terminal_id,row.sale_id);const a=clips.get(k)??[];a.push(row);clips.set(k,a);}
  }
 }
 const quality=new Map<string,VisualQuality>();
 const supplementary=new Map<string,SupplementaryReview>();
 const reviewEstimates=new Map<string,number>();
 const rows:ReportSale[]=sales.map(s=>{
  const id=saleIdentity(s), parts=clips.get(key(s.branchCode,s.terminalId,id))??[];
  const expected=planPdvSaleClipParts(s);
  // Same expected parts as the current receipt-led Agent; even cancellations can have footage.
  let analysis:ReportSale["analysis"]="unknown";
  if(!expected.length)analysis="not_eligible";
  else if(parts.some(p=>p.status==="unavailable"||p.analysis_state==="inconclusive"))analysis="failed";
  else if(parts.length===expected.length&&pdvSaleClipCompleteness({parts:parts.map(p=>({partIndex:p.part_index,partCount:p.part_count,status:p.status}))})==="ready"&&parts.every(p=>p.analysis_state==="analyzed"))analysis="analyzed";
  else if(parts.length===expected.length&&parts.every(p=>["pending","retry","claimed","ready"].includes(p.status)))analysis="pending";
  if(analysis==="analyzed"){
   const counts=parts.map(p=>p.analysis_counter_visible_items).filter((n):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=1&&n<=100);
   quality.set(s.key,{limited:parts.some(p=>p.analysis_count_limited!==false),visible:counts.length?Math.max(...counts):null});
  }
  const estimate=pdvReceiptVisualEstimate(parts);
  const opinion=interpretStoredSale({parts,videoReady:parts.length>0&&pdvSaleClipCompleteness({parts:parts.map(p=>({partIndex:p.part_index,partCount:p.part_count,status:p.status}))})==="ready",registeredUnits:s.registeredUnits,cancelledUnits:s.cancelledUnits,hasItemCancellation:s.hasItemCancellation,possibleItems:estimate?.possibleItems??null});
  if(opinion&&s.hasPaymentRecord===true&&!s.isReversed&&(s.totalAmount??0)>0)supplementary.set(s.key,opinion);
  const possibleDifference=parts.length>0&&s.zoneId?isPdvDifferenceCandidate({
    registered_units:s.registeredUnits,cancelled_units:s.cancelledUnits,has_item_cancellation:s.hasItemCancellation,
    is_reversed:s.isReversed,has_payment_record:s.hasPaymentRecord,pdv_sale_clips:parts,
  },{cameraId:s.cameraId,zoneId:s.zoneId},Date.parse(now)):null;
  if(possibleDifference===true&&estimate)reviewEstimates.set(s.key,estimate.possibleItems);
  const cents=s.totalAmount===null?null:Math.round(s.totalAmount*100);
  return {branch:s.branchCode,terminal:s.terminalId,saleId:id,at:s.receivedAt,paid:s.hasPaymentRecord===true,reversed:s.isReversed===true,
   itemCancellation:s.hasItemCancellation,amountCents:cents!==null&&Number.isSafeInteger(cents)&&cents>=0?cents:null,analysis,possibleDifference};
 });
 return {rows,complete,quality,supplementary,reviewEstimates,clips:[...clips.values()].flat()};
}
/** Authorize against the SAME server-selected organization + verified Auth/MFA
 * as Avisos. Scope and retention are checked again on every read; no media access. */
export async function loadDailyReport(scope:Scope){
 const actor=await requirePushActor();
 const organization=await getCurrentOrganization(actor.userId);
 if(!organization||organization.id!==actor.organizationId||scope.org&&scope.org!==organization.id)return null;
 return loadOrganizationDailyReport(organization,scope,await createClient(),"session");
}
/** Internal cron-only entry, no caller-controlled organization from HTTP. */
async function loadReportWindow(organization:{id:string;name:string},scope:Scope,client:Client|ReturnType<typeof createAdminClient>,rolling=false,rollingCameraIds?:readonly string[],period:ActivityPeriod="day",monthlyMode?:"sales"|"events"|"all",monthlyLocal=false,fixedSalesDay?:string){
 const [sitesRes,camerasRes,entitlements]=await Promise.all([
  client.from("sites").select("id,name,timezone,created_at").eq("organization_id",organization.id).order("created_at").order("id").limit(101),
  client.from("cameras").select("id,site_id,name,source_kind,created_at").eq("organization_id",organization.id).order("id").limit(501),
  client.from("camera_entitlements").select("camera_id,assistant_access_allowed,monitoring_allowed,access_source,period_starts_at,capture_ends_at,metadata_retention_days,trial_run_id").eq("organization_id",organization.id).limit(501)
 ]);
 if(sitesRes.error||camerasRes.error||entitlements.error||!sitesRes.data?.length||sitesRes.data.length>100||!camerasRes.data||camerasRes.data.length>500||!entitlements.data||entitlements.data.length>500)return null;
 const sites=sitesRes.data;
 const cameraRows=camerasRes.data.filter(c=>c.source_kind==="live_camera");
 if(scope.site&&!sites.some(s=>s.id===scope.site))return null;
 if(scope.camera&&!cameraRows.some(c=>c.id===scope.camera&&(!scope.site||c.site_id===scope.site)))return null;
 const selectedSite=scope.site||cameraRows.find(c=>c.id===scope.camera)?.site_id;
 const timezone=fixedSalesDay?"America/Sao_Paulo":String(sites.find(s=>s.id===selectedSite)?.timezone??sites[0]!.timezone??"America/Sao_Paulo");
 const now=new Date().toISOString(),date=fixedSalesDay??(rolling?reportLocalDay(now,timezone):scope.date??previousReportDay(now,timezone));
 if(!isReportDate(date)||date>reportLocalDay(now,timezone)||fixedSalesDay&&(period!=="day"||monthlyMode!=="sales"||!monthlyLocal||fixedSalesDay>=reportLocalDay(now,timezone))||scope.branch&&scope.branch.length>100||scope.terminal&&scope.terminal.length>100)return null;
 // Keep 24 local clock-hour slots, including the current (possibly incomplete) hour.
 const localMinute=Number(new Intl.DateTimeFormat("en-US",{timeZone:timezone,minute:"numeric"}).format(new Date(now)));
 const hourStart=Math.floor(Date.parse(now)/60000)*60000-localMinute*60000;
 const from=rolling&&!fixedSalesDay?(period==="month"?dateOnlyToIso(addDaysToDateOnly(date,-29),timezone):new Date(hourStart-23*3600_000).toISOString()):dateOnlyToIso(date,timezone),to=rolling&&!fixedSalesDay?now:dateOnlyToIso(addDaysToDateOnly(date,1),timezone);
 if(!from||!to||Date.parse(from)>=Date.parse(to))return null;
 const day={date,timezone}, rights=new Map(entitlements.data.map(e=>[String(e.camera_id),e]));
 // The entitlement resolver intentionally leaves period_starts_at null
 // during trial exploration. Restore only the authorized trial's actual
 // capture start; never extend its capture or exploration window.
 const trialIds=[...new Set(entitlements.data.filter(e=>e.assistant_access_allowed===true&&e.access_source==="trial"&&e.trial_run_id).map(e=>String(e.trial_run_id)))];
 if(trialIds.length){
  const trials=await createAdminClient().from("trial_runs").select("id,capture_started_at,capture_ends_at,exploration_ends_at")
   .eq("organization_id",organization.id).in("id",trialIds).limit(501);
  if(trials.error||!trials.data)return null;
  const trialById=new Map(trials.data.map(t=>[String(t.id),t]));
  for(const e of rights.values()){
   if(e.access_source!=="trial")continue;
   const t=trialById.get(String(e.trial_run_id));
   if(!t?.capture_started_at||!t.capture_ends_at||!t.exploration_ends_at||Date.parse(t.exploration_ends_at)<=Date.parse(now)){
    e.assistant_access_allowed=false;continue;
   }
   e.period_starts_at=t.capture_started_at;e.capture_ends_at=t.capture_ends_at;
  }
 }
 const visible=cameraRows.filter(c=>{
   const e=rights.get(String(c.id));
   const days=Number(e?.metadata_retention_days);
   if(!e||e.assistant_access_allowed!==true||!Number.isFinite(days)||days<=0||Date.parse(to)<=Date.parse(now)-days*DAY||Date.parse(to)<=Date.parse(String(c.created_at)))return false;
   if(e.access_source==="trial"&&(!e.period_starts_at||!e.capture_ends_at||Date.parse(to)<=Date.parse(e.period_starts_at)||Date.parse(from)>=Date.parse(e.capture_ends_at)))return false;
   return true;
 });
 const selected=visible.filter(c=>(!selectedSite||c.site_id===selectedSite)&&(!scope.camera||c.id===scope.camera)&&(!rolling||!rollingCameraIds||rollingCameraIds.includes(String(c.id))));
 if(!selected.length)return {empty:true as const,organization,day,sites,cameras:visible};
 const ids=selected.map(c=>String(c.id));
 // PDV reads via the existing authorized gate; its display cap does not apply here.
 // First identify candidate integrated cameras; do not pass unrelated VIP cameras
 // into the existing PDV loader's 32-camera guard.
 const configured=await createAdminClient().from("pdv_legal_camera_bindings").select("camera_id,branch_code,terminal_id").eq("organization_id",organization.id).in("camera_id",ids).eq("status","draft").limit(501);
 if(configured.error||!configured.data||configured.data.length>500)return null;
 const configuredIds=new Set(configured.data.map(c=>String(c.camera_id)));
 const fiscalIds=[...configuredIds];
 const pdv=fiscalIds.length>0&&fiscalIds.length<=32&&!(period==="month"&&(monthlyMode==="events"||monthlyLocal))?await loadPdvMonitoringSales({organizationId:organization.id,selectedCameraIds:fiscalIds,fromIso:from,toIso:to,countDayFromIso:from,completeReportRange:true,...(period==="month"?{exportRange:true}:{})}):null;
 const fiscalCameraIds=new Set(pdv?.cameraIds??[]);
 const bindings=pdv?.reportBindings??[];
 const fiscalFilter=Boolean(scope.branch||scope.terminal);
 const matchedBindings=bindings.filter(b=>(!scope.branch||b.branchCode===scope.branch)&&(!scope.terminal||b.terminalId===scope.terminal));
 if(fiscalFilter&&!matchedBindings.length)return null;
 const reportCameraIds=fiscalFilter?[...new Set(matchedBindings.map(b=>b.cameraId))]:ids;
 // The monitoring timeline includes independent events from all cameras,
 // including the cash register. Historical daily report rules stay unchanged.
 const conventional=fiscalFilter||fixedSalesDay||period==="month"&&monthlyMode==="sales"?[]:rolling?ids:ids.filter(id=>!configuredIds.has(id)&&!fiscalCameraIds.has(id));
 const queryEvents=()=>client.from("events").select("id,started_at,camera_id,trial_run_id,outside_declared_hours,after_confirmed_closing",{count:"exact"})
   .eq("organization_id",organization.id).in("camera_id",conventional).gte("started_at",from).lt("started_at",to).is("deleted_at",null).gt("expires_at",now)
   .or("human_verdict.is.null,human_verdict.neq.irrelevant").order("started_at").order("id");
 const events:{id:string;at:string;outside:boolean}[]=[];
 let eventComplete=true,countBefore:number|null=null,rawCount=0;
 if(conventional.length){
  for(let offset=0;offset<MAX_EVENTS;offset+=500){
   const result=await queryEvents().range(offset,offset+499);
   if(result.error||!result.data||result.count===null){eventComplete=false;break;}
   countBefore??=result.count;if(countBefore!==result.count||countBefore>MAX_EVENTS){eventComplete=false;break;}
   rawCount+=result.data.length;
   for(const row of result.data){
    const e=rights.get(String(row.camera_id))!,t=Date.parse(row.started_at);
    if(t<Date.parse(now)-Number(e.metadata_retention_days)*DAY)continue;
    if(e.access_source==="trial"&&(row.trial_run_id!==e.trial_run_id||t<Date.parse(String(e.period_starts_at))||t>=Date.parse(String(e.capture_ends_at))))continue;
    events.push({id:String(row.id),at:String(row.started_at),outside:row.outside_declared_hours===true||row.after_confirmed_closing===true});
   }
   if(rawCount>=countBefore)break;
   if(result.data.length<500){eventComplete=false;break;}
  }
  if(conventional.length&&countBefore!==rawCount)eventComplete=false;
 }
 return {empty:false as const,organization,day,sites,cameras:visible,selected,rights,now,from,to,timezone,configuredIds,fiscalIds,fiscalCameraIds,pdv,bindings,fiscalFilter,matchedBindings,reportCameraIds,conventional,events,eventComplete};
}
export async function loadOrganizationDailyReport(organization:{id:string;name:string},scope:Scope,client:Client|ReturnType<typeof createAdminClient>,protectAccess?:"session"|"worker"){
 const window=await loadReportWindow(organization,scope,client);
 if(!window)return null;
 const protectAllowed=protectAccess&&protectInstallationEnabled()&&!scope.camera&&!scope.branch&&!scope.terminal;
 const protectPromise=protectAllowed
   ? Promise.resolve(client.rpc(protectAccess==="worker"?"protect_daily_report_internal":"protect_daily_report",
      {p_org:organization.id,p_site:scope.site??null,p_date:window.day.date})).then(({data,error})=>{
       const parsed=protectDailyReport.safeParse(data);
       return !error&&parsed.success?{sites:parsed.data,failed:false}:{sites:[],failed:true};
      }).catch(()=>({sites:[],failed:true}))
   : Promise.resolve({sites:[],failed:false});
 if(window.empty)return {organization,day:window.day,sites:window.sites,cameras:window.cameras,protect:await protectPromise,report:null};
 const {day,sites,cameras:visible,selected,rights,now,from,to,timezone,configuredIds,fiscalIds,fiscalCameraIds,pdv,bindings,fiscalFilter,matchedBindings,reportCameraIds,conventional,events,eventComplete}=window;
 // Current health observations and capture sessions are not continuous guarantees;
 // until the hourly coverage source is verified, absence of events remains unknown.
 const [observations,sessions,incidents,intelligent,technical]=await Promise.all([
  conventional.length?createAdminClient().rpc("daily_report_observation_hours",{p_org:organization.id,p_camera_ids:conventional,p_from:from,p_to:to,p_timezone:timezone}):Promise.resolve({data:[],error:null}),
  client.from("site_operating_sessions").select("id,site_id,camera_id,status,opened_at,closed_at,opening_precision,closing_precision,opening_window_start_at,opening_window_end_at,closing_window_start_at,closing_window_end_at")
   .eq("organization_id",organization.id).in("camera_id",reportCameraIds).lt("opened_at",to).or("closed_at.is.null,closed_at.gte."+from).order("opened_at").limit(501),
  client.from("camera_health_incidents").select("id,camera_id,title,severity,incident_type,status,first_observed_at,last_observed_at,resolved_at")
   .eq("organization_id",organization.id).in("camera_id",reportCameraIds).lt("first_observed_at",to).or("resolved_at.is.null,resolved_at.gte."+from).neq("status","dismissed").order("first_observed_at").limit(501),
  client.from("intelligent_alerts").select("id,camera_id,alert_code,title,severity,first_observed_at").eq("organization_id",organization.id).in("camera_id",reportCameraIds).in("alert_code",AVISO_KINDS.filter(k=>k.source==="intelligent").map(k=>k.code)).gte("first_observed_at",from).lt("first_observed_at",to).order("first_observed_at",{ascending:false}).limit(1001),
  client.from("operational_alerts").select("id,camera_id,alert_code,title,severity,first_observed_at").eq("organization_id",organization.id).in("camera_id",reportCameraIds).in("alert_code",AVISO_KINDS.filter(k=>k.source==="operational").map(k=>k.code)).gte("first_observed_at",from).lt("first_observed_at",to).order("first_observed_at",{ascending:false}).limit(1001)
 ]);
 const observed=Array.from({length:24},()=>0);
 if(!observations.error&&Array.isArray(observations.data))for(const r of observations.data as {hour:number;camera_count:number}[]){if(Number.isInteger(r.hour)&&r.hour>=0&&r.hour<24&&Number.isSafeInteger(Number(r.camera_count)))observed[r.hour]=Number(r.camera_count);}
 // Observations prove only that the camera reported an image at some point in the hour.
 // A positive observation is partial evidence, never a continuous coverage claim.
 const operational=aggregateReportEvents(day,events,observed.map(n=>n>0?"partial":"unknown"));
 // Use retention and trial boundaries even for derived operational records.
 const withinRights=(cameraId:string,at:string)=>{
  const e=rights.get(cameraId),t=Date.parse(at);
  return !!e&&Number.isFinite(t)&&t>=Date.parse(now)-Number(e.metadata_retention_days)*DAY&&
   (e.access_source!=="trial"||(t>=Date.parse(String(e.period_starts_at))&&t<Date.parse(String(e.capture_ends_at))));
 };
 const alertRows=[intelligent,technical].every(r=>!r.error&&r.data&&r.data.length<=1000)?[...intelligent.data!,...technical.data!].filter(a=>withinRights(String(a.camera_id),String(a.first_observed_at))).sort((a,b)=>Date.parse(b.first_observed_at)-Date.parse(a.first_observed_at)):null;
 const operatingSessions=!sessions.error&&sessions.data&&sessions.data.length<=500?sessions.data.filter(s=>withinRights(String(s.camera_id),String(s.opened_at))):null;
 const healthIncidents=!incidents.error&&incidents.data&&incidents.data.length<=500?incidents.data.filter(s=>withinRights(String(s.camera_id),String(s.first_observed_at))):null;
 const fiscalAvailable=!!pdv?.connected;
 let fiscal:ReturnType<typeof aggregateReportSales>|null=null;
 let fiscalIntelligence:(ReturnType<typeof summarizePdvOperations>&{overlap:number;reviewWithOverlap:number;reviewQueue:{key:string;at:string;terminal:string;units:number;visible:number|null;estimate:number|null;overlap:boolean;cancelled:boolean}[]})|null=null;
 let fiscalProducts:Awaited<ReturnType<typeof loadPdvProductIntelligence>>=null;
 let fiscalComparison:{date:string;revenueCents:number;sales:number}|null=null;
 let fiscalSupplementary:{partial:number;review:number;insufficient:number;unavailable:number;examples:{key:string;at:string;title:string;summary:string}[]}|null=null;
 let fiscalSceneContext:{observations:number;outsideClipWindows:number;review:number;lowConfidence:number}|null=null;
 if(pdv?.connected){
  const retainedSales=pdv.sales.filter(s=>{const e=rights.get(s.cameraId);if(!e||!selected.some(c=>c.id===s.cameraId))return false;const t=Date.parse(s.receivedAt);if(t<Date.parse(now)-Number(e.metadata_retention_days)*DAY)return false;if(e.access_source==="trial"&&(t<Date.parse(String(e.period_starts_at))||t>=Date.parse(String(e.capture_ends_at))))return false;return true;});
  const selectedSales=retainedSales.filter(s=>(!scope.branch||s.branchCode===scope.branch)&&(!scope.terminal||s.terminalId===scope.terminal));
  const analysis=await fiscalAnalysis(organization.id,selectedSales,now);
  const coverage=await createAdminClient().rpc("daily_report_fiscal_coverage",{p_org:organization.id,p_branches:fiscalFilter?[...new Set(matchedBindings.map(b=>b.branchCode))]:pdv.reportBranches??[],p_from:from,p_to:to});
  const complete=!!pdv.reportSourceComplete&&analysis.complete&&retainedSales.length===pdv.sales.length&&
   fiscalIds.every(id=>fiscalCameraIds.has(id))&&!coverage.error&&coverage.data===true;
  fiscal=aggregateReportSales(day,analysis.rows,complete);
  if(complete){
   const counts={partial:0,review:0,insufficient:0,unavailable:0};
   for(const opinion of analysis.supplementary.values())counts[opinion.status]++;
   fiscalSupplementary={...counts,examples:selectedSales.flatMap(s=>{const p=analysis.supplementary.get(s.key);return p?[{key:s.key,at:s.receivedAt,title:p.title,summary:p.summary,status:p.status}]:[];})
    .sort((a,b)=>Number(b.status==="review")-Number(a.status==="review")||Date.parse(b.at)-Date.parse(a.at)).slice(0,12)};
   if(protectAccess==="session"){
    fiscalProducts=await loadPdvProductIntelligence(organization.id,selectedSales).catch(()=>null);
    // Camera-wide context, never attribution to a receipt or a terminal. No
    // events are counted for terminal/branch-specific filters on a shared camera.
    if(!fiscalFilter&&fiscalIds.length){
     try{
      const windows=analysis.clips.filter(p=>p.status==="ready").map(p=>({camera:p.camera_id,start:Date.parse(p.requested_start_at),end:Date.parse(p.requested_end_at)}));
      const result=await client.from("events").select("id,camera_id,started_at,ended_at,confidence,requires_review,trial_run_id",{count:"exact"})
       .eq("organization_id",organization.id).in("camera_id",fiscalIds).gte("started_at",from).lt("started_at",to).is("deleted_at",null).gt("expires_at",now).limit(1001);
      if(!result.error&&result.data&&result.count===result.data.length&&result.data.length<=1000){
       const rows=result.data.filter(e=>{const r=rights.get(String(e.camera_id)),t=Date.parse(e.started_at);return !!r&&r.assistant_access_allowed===true&&t>=Date.parse(now)-Number(r.metadata_retention_days)*DAY&&(r.access_source!=="trial"||(e.trial_run_id===r.trial_run_id&&t>=Date.parse(String(r.period_starts_at))&&t<Date.parse(String(r.capture_ends_at))));});
       fiscalSceneContext={observations:rows.length,outsideClipWindows:rows.filter(e=>{const start=Date.parse(e.started_at),end=Date.parse(e.ended_at??e.started_at);return !windows.some(w=>w.camera===e.camera_id&&w.start<=end&&w.end>=start);}).length,review:rows.filter(e=>e.requires_review===true).length,lowConfidence:rows.filter(e=>e.confidence!==null&&Number(e.confidence)<0.5).length};
      }
     }catch{/* optional context never blocks report */}
    }
    // Compare completed calendar days only, with the same scope and reconciled fiscal coverage.
    if(day.date<reportLocalDay(now,timezone)){
     const previousDate=addDaysToDateOnly(day.date,-7);
     const previous=await loadReportWindow(organization,{...scope,date:previousDate},client).catch(()=>null);
     if(previous&&!previous.empty&&previous.timezone===timezone&&previous.pdv?.connected&&previous.pdv.reportSourceComplete&&
       JSON.stringify([...previous.reportCameraIds].sort())===JSON.stringify([...reportCameraIds].sort())){
      const bindingKeys=(xs:typeof bindings)=>xs.map(b=>JSON.stringify([b.branchCode,b.terminalId,b.cameraId,b.zoneId])).sort();
      if(JSON.stringify(bindingKeys(previous.matchedBindings))===JSON.stringify(bindingKeys(matchedBindings))&&previous.fiscalIds.every(id=>previous.fiscalCameraIds.has(id))){
       const past=previous.pdv.sales.filter(s=>{
        const e=previous.rights.get(s.cameraId),t=Date.parse(s.receivedAt);
        return !!e&&previous.selected.some(c=>c.id===s.cameraId)&&t>=Date.parse(previous.now)-Number(e.metadata_retention_days)*DAY&&
         (e.access_source!=="trial"||(t>=Date.parse(String(e.period_starts_at))&&t<Date.parse(String(e.capture_ends_at))));
       });
       const previousCoverage=await createAdminClient().rpc("daily_report_fiscal_coverage",{p_org:organization.id,p_branches:fiscalFilter?[...new Set(previous.matchedBindings.map(b=>b.branchCode))]:previous.pdv.reportBranches??[],p_from:previous.from,p_to:previous.to});
       if(past.length===previous.pdv.sales.length&&!previousCoverage.error&&previousCoverage.data===true){
        const summary=summarizePdvOperations(past.filter(s=>(!scope.branch||s.branchCode===scope.branch)&&(!scope.terminal||s.terminalId===scope.terminal)),timezone);
        fiscalComparison={date:previousDate,revenueCents:summary.revenueCents,sales:summary.sales};
       }
      }
     }
    }
   }
   const overlap=overlappingFiscalSales(retainedSales);
   const reviewed=new Set(analysis.rows.filter(r=>r.possibleDifference===true).map(r=>key(r.branch,r.terminal,r.saleId)));
   fiscalIntelligence={...summarizePdvOperations(selectedSales,timezone,analysis.quality),
    overlap:selectedSales.filter(s=>overlap.has(s.key)).length,
    reviewWithOverlap:selectedSales.filter(s=>overlap.has(s.key)&&reviewed.has(key(s.branchCode,s.terminalId,saleIdentity(s)))).length,
    reviewQueue:selectedSales.filter(s=>reviewed.has(key(s.branchCode,s.terminalId,saleIdentity(s))))
      .map(s=>({key:s.key,at:s.receivedAt,terminal:s.zoneName??"Caixa "+s.terminalId.slice(-4),units:s.registeredUnits,
        visible:analysis.quality.get(s.key)?.visible??null,estimate:analysis.reviewEstimates.get(s.key)??null,overlap:overlap.has(s.key),cancelled:s.hasItemCancellation}))
      .sort((a,b)=>Number((b.estimate??0)>b.units)-Number((a.estimate??0)>a.units)||Number(a.overlap)-Number(b.overlap)||Number(b.cancelled)-Number(a.cancelled)||Date.parse(b.at)-Date.parse(a.at)).slice(0,12)};
  }
 }
 return {organization,day,sites,cameras:visible,protect:await protectPromise,report:{operational,eventComplete,conventionalCount:conventional.length,outside:events.filter(e=>e.outside).length,
  fiscal,fiscalIntelligence,fiscalProducts,fiscalComparison,fiscalSupplementary,fiscalSceneContext,fiscalAvailable,fiscalConfigured:configuredIds.size>0,lastUpdated:now,operatingSessions,healthIncidents,observed,alertCount:alertRows?.length??null,alerts:alertRows?.slice(0,10)??[],bindings,reportCameraCount:reportCameraIds.length}};
}

/** Same authorization, retention and fiscal visibility as the daily report.
 * No historical report generation, media, analysis, or push dispatch. */
export async function loadRollingActivity(expectedOrganizationId:string,siteId?:string,cameraIds?:readonly string[],period:ActivityPeriod="day",mode:"sales"|"events"|"all"="all",localConnected=false,fixedSalesDay?:string){
 const actor=await requirePushActor();
 const organization=await getCurrentOrganization(actor.userId);
 if(!organization||organization.id!==actor.organizationId||organization.id!==expectedOrganizationId)return null;
 const window=await loadReportWindow(organization,siteId?{site:siteId}:{},await createClient(),true,cameraIds,period,mode,localConnected,fixedSalesDay);
 if(!window||window.empty)return null;
 const {from,to,timezone,events,eventComplete,conventional,configuredIds,fiscalIds,fiscalCameraIds,pdv,rights,selected,now}=window;
 const clock=new Intl.DateTimeFormat("pt-BR",{timeZone:timezone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
 const dateTime=new Intl.DateTimeFormat("pt-BR",{timeZone:timezone,day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
 const start=Date.parse(from),end=Date.parse(to);
 const localDay=reportLocalDay(to,timezone);
 const daily=period==="month";
 const dates=Array.from({length:daily?30:24},(_,i)=>daily?addDaysToDateOnly(localDay,i-29):"");
 const starts=dates.map((date,i)=>daily?Date.parse(dateOnlyToIso(date,timezone)!):start+i*3600_000);
 const hours=starts.map((at,i)=>{
  const until=daily?Date.parse(dateOnlyToIso(addDaysToDateOnly(dates[i]!,1),timezone)!):at+3600_000;
  return {startIso:new Date(at).toISOString(),date:dates[i]!,label:daily?dates[i]!.slice(8,10)+"/"+dates[i]!.slice(5,7):clock.format(at),range:dateTime.format(at)+" – "+dateTime.format((daily?Math.min(until,end):until)-1),events:0,sales:0};
 });
 function bucket(at:string){
  const t=Date.parse(at);
  return hours[activityBucketIndex(starts,end,t)];
 }
 const seenEvents=new Set<string>();
 for(const event of events){
  if(seenEvents.has(event.id))continue;
  const hour=bucket(event.at);if(hour){hour.events++;seenEvents.add(event.id);}
 }
 const seenSales=new Set<string>();
 for(const sale of pdv?.sales??[]){
  const e=rights.get(sale.cameraId),t=Date.parse(sale.receivedAt);
  if(!e||!selected.some(c=>c.id===sale.cameraId)||t<end-Number(e.metadata_retention_days)*DAY||
    (e.access_source==="trial"&&(t<Date.parse(String(e.period_starts_at))||t>=Date.parse(String(e.capture_ends_at))))||seenSales.has(sale.key))continue;
  const hour=bucket(sale.receivedAt);if(hour){hour.sales++;seenSales.add(sale.key);}
 }
 const monthLocal=daily&&localConnected&&mode!=="events"?await loadLocalPdvMonthlySales({organizationId:organization.id,cameraIds:selected.map(c=>String(c.id)),from,to,visibleFromByCamera:Object.fromEntries(selected.map(c=>{const e=rights.get(String(c.id))!;return [String(c.id),Math.max(Date.parse(from),end-Number(e.metadata_retention_days)*DAY,Date.parse(String(c.created_at)),e.access_source==="trial"?Date.parse(String(e.period_starts_at)):0)];})),visibleToByCamera:Object.fromEntries(selected.map(c=>{const e=rights.get(String(c.id))!;return [String(c.id),e.access_source==="trial"?Math.min(end,Date.parse(String(e.capture_ends_at))):end];}))}):null;
 if(monthLocal?.connected)for(const at of monthLocal.receivedAt){const day=bucket(at);if(day)day.sales++;}
 const fiscalAvailable=daily&&localConnected?monthLocal?.connected===true:!!pdv?.connected&&(!daily||typeof pdv.totalSalesCount==="number"&&pdv.totalSalesCount===pdv.sales.length);
 const coverage=!daily&&!localConnected&&fiscalAvailable?await createAdminClient().rpc("daily_report_fiscal_coverage",{p_org:organization.id,p_branches:pdv?.reportBranches??[],p_from:from,p_to:to}):null;
 const fiscalComplete=!!pdv?.reportSourceComplete&&seenSales.size===pdv.sales.length&&fiscalIds.every(id=>fiscalCameraIds.has(id))&&!!coverage&&!coverage.error&&coverage.data===true;
 const fixedCameraIds=fixedSalesDay?selected.filter(c=>{const e=rights.get(String(c.id))!;return start>=Date.parse(now)-Number(e.metadata_retention_days)*DAY&&(e.access_source!=="trial"||(start>=Date.parse(String(e.period_starts_at))&&end<=Date.parse(String(e.capture_ends_at))));}).map(c=>String(c.id)):undefined;
 return {hours,from,to,fixedCameraIds,period:dateTime.format(start)+" – "+dateTime.format(end),hasEvents:conventional.length>0,eventComplete,hasSales:configuredIds.size>0,fiscalAvailable,fiscalComplete};
}
