import "server-only";
import {createClient} from "@/src/lib/supabase/server";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {dateOnlyToIso,addDaysToDateOnly} from "@/src/lib/event-search-data";
import {rubiPanelConfig} from "./rubi-panel-config";
import {periodReviewEnabled} from "./rubi-period-review-service";
import {rubiLivePrincipal} from "./rubi-visit-live-scope";
import {loadLocalPdvBindings} from "@/src/lib/pdv-module-sales-data";
import {dailyCandidates,dailyFactCounts,type DailyFact,type DailyWindow} from "./rubi-daily-review";
export const RUBI_ZONE="America/Sao_Paulo";
export function rubiLocalDay(date=new Date()){
 return new Intl.DateTimeFormat("en-CA",{timeZone:RUBI_ZONE,year:"numeric",month:"2-digit",day:"2-digit"}).format(date);
}
const validDay=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+"T00:00:00Z"))&&new Date(s+"T00:00:00Z").toISOString().slice(0,10)===s;
export function rubiDailyScope(org:string){
 const c=periodReviewEnabled()?rubiPanelConfig():null;
 return c?.config.bindings.organizationId===org?c:null;
}
export async function loadRubiDailyReview(principal:string,org:string,requested:string){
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
  const [report,visual]=await Promise.all([
   admin.from("onii_daily_facts").select("sale_id, imported_at, review_channel, status:fact->>status, at:fact->>sourceTransactionAt")
    .eq("module_id",b.moduleId).eq("local_date",day).order("sale_id").limit(1000).abortSignal(signal),
   db.from("operational_sessions").select("id,started_at,ended_at,status,chapter_count")
    .eq("organization_id",org).eq("site_id",b.siteId).eq("camera_id",general)
    .in("session_type",["visitor_stay","customer_service"]).in("status",["completed","closed_by_inactivity"])
    .gte("started_at",from).lt("started_at",to).not("ended_at","is",null)
    .order("started_at",{ascending:false}).order("id",{ascending:false}).limit(1000).abortSignal(signal),
  ]);
  if(report.error||visual.error||signal.aborted||!report.data||!visual.data)return null;
  if(!report.data.length)return {day,lastDay,state:"awaiting" as const};
  const facts:DailyFact[]=report.data.map(f=>({id:f.sale_id,status:f.status??"",at:f.at??"",channel:f.review_channel}));
  const rows:DailyWindow[]=visual.data.filter(w=>typeof w.ended_at==="string").map(w=>({...w,ended_at:w.ended_at!}));
  const complete=report.data.length<1000&&visual.data.length<1000&&facts.every(f=>Number.isFinite(Date.parse(f.at))&&["Sucesso","Cancelada","Pendente"].includes(f.status));
  const candidates=dailyCandidates(rows,facts,complete);
  const importedAt=report.data.map(f=>f.imported_at).sort().at(-1)??null;
  return {day,lastDay,state:"report" as const,rows,candidates,counts:dailyFactCounts(facts),complete,importedAt};
 }catch{return null;}
}
