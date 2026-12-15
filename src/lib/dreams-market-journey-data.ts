import "server-only";
import {createClient} from "@/src/lib/supabase/server";
import {loadPdvMonitoringSales} from "@/src/pdv-legal/monitoring-sales";
import {marketFiscalContext} from "./dreams-market-journey-policy";
const ORG="551ce365-83ed-40b4-9b28-574e0adb228f",SITE="46846a70-9043-4a6f-917e-b75513e71c5c";
const ENTRANCE="95e7288a-575b-4921-872e-8300837b93bf",CHECKOUT="0d161b00-3643-4908-a40b-e22f90f16c2e";
export async function loadDreamsMarketReview(organizationId:string){
 if(organizationId!==ORG)return null;
 const db=await createClient();
 const to=new Date().toISOString(),from=new Date(Date.now()-24*3600000).toISOString();
 const [sessions,gestures,sales]=await Promise.all([
  db.from("operational_sessions").select("id,started_at,last_event_at,ended_at,status,closure_reason,chapter_count,confidence")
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
 if(chapters.error)return {status:"unavailable" as const,periods:[],gestures:[]};
 const eventIds=[...new Set((chapters.data??[]).map(c=>c.event_id))];
 const records=eventIds.length?await db.from("events").select("id,started_at,headline,camera_id").eq("organization_id",ORG).eq("site_id",SITE).eq("camera_id",ENTRANCE).in("id",eventIds).is("deleted_at",null):{data:[],error:null};
 if(records.error)return {status:"unavailable" as const,periods:[],gestures:[]};
 const eventMap=new Map((records.data??[]).map(e=>[e.id,e]));
 const periods=(sessions.data??[]).flatMap(s=>{
  const evidence=(chapters.data??[]).filter(c=>c.session_id===s.id).flatMap(c=>{const e=eventMap.get(c.event_id);return e?[e]:[];});
  if(!evidence.length)return [];
  const end=s.last_event_at??s.ended_at;
  if(!end)return [];
  const a=new Date(Math.max(Date.parse(from),Date.parse(s.started_at)-120000)).toISOString();
  const b=new Date(Math.min(Date.parse(to),Date.parse(end)+120000)).toISOString();
  // The loader verifies the receipt list, not continuity of PDV sync windows.
  // No absence claim or individual purchase conclusion is possible here.
  const fiscal=marketFiscalContext(sales.sales.filter(r=>r.branchCode==="37766"&&r.cameraId===CHECKOUT),a,b,false);
  return [{id:s.id,startedAt:s.started_at,endedAt:end,evidence:evidence.slice(0,6),chapterCount:s.chapter_count,closureReason:s.closure_reason,windowFrom:a,windowTo:b,fiscal,sourceComplete}];
 });
 return {status:"ok" as const,periods,gestures:gestures.data??[]};
}
