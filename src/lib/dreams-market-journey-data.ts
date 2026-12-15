import "server-only";
import {createClient} from "@/src/lib/supabase/server";
import {loadPdvMonitoringSales} from "@/src/pdv-legal/monitoring-sales";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {marketFiscalContext,hasMarketFiscalCoverage,evaluateMarketJourneyContinuity,reconcileMarketJourneyFiscal} from "./dreams-market-journey-policy";
const ORG="551ce365-83ed-40b4-9b28-574e0adb228f",SITE="46846a70-9043-4a6f-917e-b75513e71c5c";
const ENTRANCE="95e7288a-575b-4921-872e-8300837b93bf",CHECKOUT="0d161b00-3643-4908-a40b-e22f90f16c2e";
export async function loadDreamsMarketReview(organizationId:string){
 if(organizationId!==ORG)return null;
 const db=await createClient();
 const to=new Date().toISOString(),from=new Date(Date.now()-24*3600000).toISOString();
 const [sessions,gestures,sales]=await Promise.all([
  db.from("operational_sessions").select("id,started_at,last_event_at,ended_at,status,closure_reason,chapter_count,confidence,probable_people_count")
   .eq("organization_id",ORG).eq("site_id",SITE).eq("camera_id",ENTRANCE).eq("session_type","visitor_stay")
   .gte("started_at",from).neq("status","open").order("started_at",{ascending:false}).limit(24),
  db.from("events").select("id,started_at,headline,tags").eq("organization_id",ORG).eq("site_id",SITE).eq("camera_id",ENTRANCE).is("deleted_at",null)
   .gte("started_at",from).overlaps("tags",["market_concealment_review","market_gesture_unverified"]).order("started_at",{ascending:false}).limit(20),
  loadPdvMonitoringSales({organizationId,selectedCameraIds:[CHECKOUT],fromIso:from,toIso:to,countDayFromIso:from,completeReportRange:true}).catch(()=>({connected:false,sales:[],reportSourceComplete:false,reportBindings:[]})),
 ]);
 if(sessions.error||gestures.error)return {status:"unavailable" as const,periods:[],gestures:[]};
 const sourceComplete=sales.connected&&sales.reportSourceComplete===true&&new Set((sales.reportBindings??[]).filter(b=>b.branchCode==="37766"&&b.cameraId===CHECKOUT).map(b=>b.terminalId)).size===2;
 const ids=(sessions.data??[]).map(s=>s.id);
 const chapters=ids.length?await db.from("operational_session_events").select("session_id,event_id,chapter_order").eq("organization_id",ORG).in("session_id",ids).order("chapter_order").limit(600):{data:[],error:null};
 if(chapters.error||(chapters.data?.length??0)>=600)return {status:"unavailable" as const,periods:[],gestures:[]};
 const eventIds=[...new Set((chapters.data??[]).map(c=>c.event_id))];
 const records=eventIds.length?await db.from("events").select("id,started_at,ended_at,headline,camera_id,tags,scene_complexity").eq("organization_id",ORG).eq("site_id",SITE).eq("camera_id",ENTRANCE).in("id",eventIds).is("deleted_at",null).or("human_verdict.is.null,human_verdict.not.in.(irrelevant,incorrect)"):{data:[],error:null};
 if(records.error)return {status:"unavailable" as const,periods:[],gestures:[]};
 const eventMap=new Map((records.data??[]).map(e=>[e.id,e]));
 // Membership and the two authorized terminals were already verified by the
 // receipt loader. Only then read this branch's internal synchronization windows.
 // Never expose raw sync metadata or use a successful heartbeat as coverage.
 let windows:{window_from:string;window_to:string}[]=[];
 if(sourceComplete){
  const result=await createAdminClient().from("pdv_legal_sync_batches").select("window_from,window_to")
   .eq("organization_id",ORG).eq("branch_code","37766").eq("state","committed")
   .lte("window_from",to).gte("window_to",from).order("window_from",{ascending:false}).limit(2500);
  if(!result.error&&result.data&&result.data.length<2500)windows=result.data;
 }
 const periods=(sessions.data??[]).flatMap(s=>{
  const evidence=(chapters.data??[]).filter(c=>c.session_id===s.id).flatMap(c=>{const e=eventMap.get(c.event_id);return e?[e]:[];});
  if(!evidence.length)return [];
  const end=s.last_event_at??s.ended_at;
  if(!end)return [];
  const continuity=evaluateMarketJourneyContinuity(evidence,s.probable_people_count,s.chapter_count);
  const accessState=continuity.state;
  const start=continuity.window?.from??s.started_at;
  const finish=continuity.window?.to??end;
  // Do not certify a fiscal window truncated by the review range.
  const rawFrom=Date.parse(start)-120000,rawTo=Date.parse(finish)+120000;
  const a=new Date(Math.max(Date.parse(from),rawFrom)).toISOString();
  const b=new Date(Math.min(Date.parse(to),rawTo)).toISOString();
  const syncComplete=sourceComplete&&accessState!=="unconfirmed"&&rawFrom>=Date.parse(from)&&rawTo<=Date.parse(to)&&hasMarketFiscalCoverage(windows,a,b);
  const scopedSales=sales.sales.filter(r=>r.branchCode==="37766"&&r.cameraId===CHECKOUT);
  const fiscal=marketFiscalContext(scopedSales,a,b,syncComplete);
  const journeyFiscal=reconcileMarketJourneyFiscal({
   receipts:scopedSales,bindings:(sales.reportBindings??[]).filter(b=>b.branchCode==="37766"&&b.cameraId===CHECKOUT),
   start:a,end:b,coverageComplete:syncComplete,
   localJourneyEvidence:continuity.window!==null&&continuity.evidence.length>0&&continuity.evidence.every(e=>e.tags?.includes("market_local_evidence")),
  });
  return [{id:s.id,startedAt:start,endedAt:finish,evidence:(continuity.window?continuity.evidence:evidence).slice(0,6),chapterCount:s.chapter_count,closureReason:s.closure_reason,windowFrom:a,windowTo:b,fiscal,journeyFiscal,sourceComplete,accessState,syncComplete,continuityReason:continuity.reason}];
 });
 return {status:"ok" as const,periods,gestures:gestures.data??[]};
}
