import "server-only";
import {outsideCheckout} from "./rubi-continuity";
import {createClient} from "@/src/lib/supabase/server";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {dateOnlyToIso,addDaysToDateOnly} from "@/src/lib/event-search-data";
import {rubiPanelConfig} from "./rubi-panel-config";
import {periodReviewEnabled} from "./rubi-period-review-service";
import {rubiLivePrincipal} from "./rubi-visit-live-scope";
import {loadLocalPdvBindings,loadModuleSalesPage} from "@/src/lib/pdv-module-sales-data";
import {dailyCandidates,dailyFactCounts,unplacedCancellations,reportedPeriodItems,type DailyFact,type DailyWindow,type DailySaleReference,type DailyCandidate} from "./rubi-daily-review";
import {localMonitoringSale} from "@/src/pdv/local-monitoring-sale";
import {loadPdvSaleVisualEvidence} from "./sale-visual-evidence";
import {saleCustomerPresentation} from "./sale-customer-presentation";
import {marketEventPresentation} from "@/src/lib/market-event-presentation";
import {loadCameraDisplayGeometry} from "@/src/lib/camera-display-geometry";
import {periodReportContext} from "./rubi-period-evidence";
export const RUBI_ZONE="America/Sao_Paulo";
export function rubiLocalDay(date=new Date()){
 return new Intl.DateTimeFormat("en-CA",{timeZone:RUBI_ZONE,year:"numeric",month:"2-digit",day:"2-digit"}).format(date);
}
const validDay=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+"T00:00:00Z"))&&new Date(s+"T00:00:00Z").toISOString().slice(0,10)===s;
export function rubiDailyScope(org:string){
 const c=periodReviewEnabled()?rubiPanelConfig():null;
 return c?.config.bindings.organizationId===org?c:null;
}
export async function loadRubiDailyReview(principal:string,org:string,requested:string,detail?:{id:string;startedAt:string;endedAt:string}){
 const c=rubiDailyScope(org);if(!c)return null;
 const b=c.config.bindings,general=c.config.scope[0].camera,checkout=c.config.scope[1].camera;
 const today=rubiLocalDay(),signal=AbortSignal.timeout(10000);
 try{
  if(!await rubiLivePrincipal(org)(principal,signal))return null;
  const bindings=await loadLocalPdvBindings({organizationId:org,cameraIds:[checkout]});
  if(!bindings.some(x=>x.dailyFile&&x.moduleId===b.moduleId&&x.terminalId===b.terminalId))return null;
  const admin=createAdminClient(),db=await createClient();
  const latest=await admin.from("onii_daily_facts").select("local_date").eq("module_id",b.moduleId)
   .lt("local_date",today).order("local_date",{ascending:false}).limit(1).abortSignal(signal).maybeSingle();
  if(latest.error)return null;
  const lastDay=latest.data?.local_date??null;
  const day=validDay(requested)?requested:lastDay;
  if(!day||!lastDay||day>lastDay||day>=today)return {day,lastDay,state:"awaiting" as const};
  const from=dateOnlyToIso(day,RUBI_ZONE),to=dateOnlyToIso(addDaysToDateOnly(day,1),RUBI_ZONE);
  if(!from||!to)return null;
  // Canonical session search is read-only and selects the same representative
  // private thumbnail as Acontecimentos/Períodos. Do not finalize sessions on view.
  const search=async()=>{
   const rows:DailyWindow[]=[],competitors:DailyWindow[]=[];const ids=new Set<string>();
   for(let offset=0;offset<1000;offset+=200){
    const result=await db.rpc("search_operational_sessions",{
     p_organization_id:org,p_from:from,p_to:to,p_camera_id:general,p_site_id:b.siteId,
     p_session_type:null,p_status:"all",p_limit:200,p_offset:offset,
    }).abortSignal(signal);
    if(result.error||!Array.isArray(result.data))return null;
    for(const row of result.data){
     if(ids.has(row.id))return null;ids.add(row.id);
     if(row.camera_id!==general||row.site_id!==b.siteId)return null;
     if(Date.parse(row.started_at)>=Date.parse(from)&&Date.parse(row.started_at)<Date.parse(to)&&["visitor_stay","customer_service"].includes(row.session_type)&&typeof row.ended_at==="string"){
      const window:DailyWindow={id:row.id,started_at:row.started_at,ended_at:row.ended_at,status:row.status,session_type:row.session_type,chapter_count:row.chapter_count,
       probable_people_count:row.probable_people_count,thumbnail_asset_id:row.thumbnail_asset_id};
      if(["completed","closed_by_inactivity"].includes(row.status))rows.push(window);
      else competitors.push(window);
     }
    }
    if(result.data.length<200||(Number(result.data[0]?.total_count)>0&&ids.size>=Number(result.data[0]?.total_count)))return {rows,competitors,complete:true};
   }
   return {rows,competitors,complete:false};
  };
  // The canonical RPC searches by start time, not overlap. Read earlier
  // windows through the authenticated client's existing RLS. They compete
  // with today's candidates but never appear as new periods on this day.
  const previous=async()=>{
   const result=await db.from("operational_sessions").select("id,started_at,ended_at,last_event_at,status,session_type,chapter_count")
    .eq("organization_id",org).eq("camera_id",general).eq("site_id",b.siteId)
    .in("session_type",["visitor_stay","customer_service"]).gt("chapter_count",0)
    .lt("started_at",from).or(`ended_at.gte.${from},and(ended_at.is.null,last_event_at.gte.${from})`)
    .limit(1000).abortSignal(signal);
   if(result.error||!result.data)return {rows:[],complete:false};
   const rows:DailyWindow[]=[];
   for(const row of result.data){
    const end=row.ended_at??row.last_event_at;
    if(typeof row.started_at!=="string"||typeof end!=="string"||!Number.isFinite(Date.parse(row.started_at))||!Number.isFinite(Date.parse(end)))return {rows:[],complete:false};
    rows.push({id:row.id,started_at:row.started_at,ended_at:end,status:row.status,session_type:row.session_type,chapter_count:row.chapter_count});
   }
   return {rows,complete:result.data.length<1000};
  };
  const [report,visual,earlier]=await Promise.all([
   admin.from("onii_daily_facts").select("sale_id, imported_at, review_channel, status:fact->>status, at:fact->>sourceTransactionAt")
    .eq("module_id",b.moduleId).eq("local_date",day).order("sale_id").limit(1000).abortSignal(signal),
   search(),previous(),
  ]);
  if(report.error||!visual||signal.aborted||!report.data)return null;
  if(!report.data.length)return {day,lastDay,state:"awaiting" as const};
  const facts:DailyFact[]=report.data.map(f=>({id:f.sale_id,status:f.status??"",at:f.at??"",channel:f.review_channel}));
  const rows=visual.rows;
  const complete=report.data.length<1000&&visual.complete&&earlier.complete&&facts.every(f=>Number.isFinite(Date.parse(f.at))&&["Sucesso","Cancelada","Pendente"].includes(f.status));
  // New time hints, including records with no visible video, require a live
  // grant for this tenant, branch and module. Never widen the fiscal window.
  let cancellationFromMs:number|null=null;
  if(complete&&facts.some(f=>f.channel==="tef"&&(f.status==="Cancelada"||f.status==="Sucesso"))){
   const grant=await admin.from("agent_pdv_modules").select("activated_at,sales_visible_from")
    .eq("id",b.moduleId).eq("organization_id",org).eq("site_id",b.siteId).eq("agent_id",b.cameras[1].agentId)
    .eq("branch_code",b.branchCode).eq("provider","onii").eq("enabled",true).eq("paused",false)
    .eq("config->>kind","onii_daily_file_v1").contains("config",{oniiVisitReview:{enabled:true}})
    .abortSignal(signal).maybeSingle();
   if(!grant.error&&grant.data?.activated_at){
    const v=grant.data.sales_visible_from;
    cancellationFromMs=Math.max(Date.parse(grant.data.activated_at),v===null?0:Date.parse(v));
   }
  }
  const scope={from,to,competitors:[...earlier.rows,...visual.competitors],cancellationFromMs};
  const candidates=dailyCandidates(rows,facts,complete,scope);
  const outside=unplacedCancellations(rows,facts,complete,scope);
  const missingCheckout=outsideCheckout(rows,facts,complete,scope);
  // Reuse the existing authorized sales and persisted analysis. Never analyse
  // a new video or assign a receipt to a person from a temporal candidate.
  const saleReferences=new Map<string,DailySaleReference>();
  const references=new Set([...candidates.values()].flatMap(v=>v.kind==="sale"&&v.factId?[v.factId]:[]));
  const mediaGeometry=await loadCameraDisplayGeometry(org,[general,checkout]);
  try{if(references.size>0&&references.size<=60&&!signal.aborted){
   const page=await loadModuleSalesPage({organizationId:org,cameraIds:[checkout],from,to,terminal:b.terminalId,fiscal:"all",limit:1000});
   if(page&&!page.nextCursor&&page.total===page.sales.length){
    const sales=page.sales.flatMap(s=>{
     const mapped=localMonitoringSale(s,"Caixa");
     return mapped?.localReceipt?.moduleId===b.moduleId&&references.has(mapped.localReceipt.saleId)?[mapped]:[];
    });
    const visualReferences=await loadPdvSaleVisualEvidence({organizationId:org,sales,summaryOnly:true});
    for(const sale of sales){
     const id=sale.localReceipt!.saleId;
     const p=saleCustomerPresentation(sale,visualReferences.get(sale.key));
     saleReferences.set(id,{...p,cancelledUnits:sale.cancelledUnits,itemCancellation:sale.hasItemCancellation,fiscalDetails:sale.fiscalDetails,totalAmount:sale.totalAmount});
    }
   }
  }
  }catch{/* Optional fiscal analysis unavailable; leave the card in review. */}
  // Only an existing event linked by canonical session membership may supply
  // a separate, qualified visual review; no inference of loss from no receipt.
  const visualReviews=new Map<string,string>();
  try{if(rows.length&&!signal.aborted){
   const chapters=await db.from("operational_session_events").select("session_id,event_id")
    .eq("organization_id",org).in("session_id",rows.map(w=>w.id)).limit(1000).abortSignal(signal);
   if(!chapters.error&&chapters.data&&chapters.data.length<1000){
    const eventIds=[...new Set(chapters.data.map(x=>x.event_id))];
    if(eventIds.length){
     const events=await db.from("events").select("id,tags,primary_event_type,corrected_event_type,requires_review,human_verdict,confidence")
      .eq("organization_id",org).eq("camera_id",general).in("id",eventIds).is("deleted_at",null).abortSignal(signal);
     if(!events.error&&events.data){
      const notes=new Map(events.data.flatMap(e=>{
       const p=marketEventPresentation({tags:Array.isArray(e.tags)?e.tags:[],eventType:e.corrected_event_type??e.primary_event_type,
        requiresReview:e.requires_review===true,humanVerdict:e.human_verdict,confidence:Number(e.confidence)});
       return p?[[e.id,p.note] as const]:[];
      }));
      for(const ch of chapters.data){const note=notes.get(ch.event_id);if(note)visualReviews.set(ch.session_id,note);}
     }
    }
   }
  }
  }catch{/* Optional visual review unavailable. */}
  const importedAt=report.data.map(f=>f.imported_at).sort().at(-1)??null;
  const reportContext=periodReportContext(detail,rows,facts,complete,{from,to});
  return {day,lastDay,state:"report" as const,reportContext,rows,candidates,missingCheckout,unplacedCancellations:outside,counts:dailyFactCounts(facts),complete,importedAt,saleReferences,visualReviews,mediaGeometry,cameraId:general,checkoutCameraId:checkout};
 }catch{return null;}
}

/** Read attempted items only for a scoped, unique temporal candidate. The
 * daily Onii report does not say which individual lines were cancelled. */
export async function loadRubiAttemptedItems(principal:string,org:string,day:string,candidate:DailyCandidate|undefined){
 const c=rubiDailyScope(org);
 if(!c||!validDay(day)||!candidate?.factId||!["cancelled","pending"].includes(candidate.kind))return null;
 const signal=AbortSignal.timeout(5000);
 try{
  if(!await rubiLivePrincipal(org)(principal,signal))return null;
  const row=await createAdminClient().from("onii_daily_facts")
   .select("status:fact->>status,items:fact->items").eq("module_id",c.config.bindings.moduleId)
   .eq("local_date",day).eq("sale_id",candidate.factId).abortSignal(signal).maybeSingle();
  if(row.error||signal.aborted||row.data?.status!==(candidate.kind==="cancelled"?"Cancelada":"Pendente"))return null;
  return reportedPeriodItems(row.data.items);
 }catch{return null;}
}
