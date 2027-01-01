import "server-only";
import {createClient} from "@/src/lib/supabase/server";
import {rubiDailyScope} from "./rubi-daily-review-service";
import {loadRubiSessionPanel} from "./rubi-panel-service";
import {periodReviewAnchor} from "./rubi-period-review";
import {eventAngle,eventPart,eventVideo} from "./rubi-event-period";
import type {VisibleEvent} from "./rubi-rescue-media";

// Only called with an RLS-visible live event with no primary clip. No
// chronological inference of an identity, a transaction or a chapter.
export async function loadEventPeriod(principal:string,org:string,event:VisibleEvent){
 try{
  const c=rubiDailyScope(org);
  if(!c?.preview)return null;
  const {scope,bindings:b}=c.config,cam=scope[0].camera;
  const angle=eventAngle(event,b.siteId,cam,scope[1].camera,Date.now());
  if(!angle||!event.endedAt)return null;
  const signal=AbortSignal.timeout(12000),db=await createClient();
  const chapter=async()=>{
   const r=await db.from("operational_session_events").select("id,session_id")
    .eq("organization_id",org).eq("event_id",event.id).limit(2).abortSignal(signal);
   return !r.error&&r.data?.length===1?r.data[0]:null;
  };
  const member=angle==="Geral"?await chapter():null;
  if(angle==="Geral"&&!member)return null;
  // A checkout event can reuse the very same camera only when precisely
  // one visible closed period contains it. Never write a period relation.
  let q=db.from("operational_sessions").select("id,organization_id,site_id,camera_id,session_type,status,started_at,ended_at,chapter_count")
   .eq("organization_id",org).eq("site_id",b.siteId).eq("camera_id",cam)
   .in("session_type",["visitor_stay","customer_service"]).in("status",["completed","closed_by_inactivity"])
   .lte("started_at",event.startedAt).gte("ended_at",event.endedAt);
  if(member)q=q.eq("id",member.session_id);
  const r=await q.limit(2).abortSignal(signal);
  if(r.error||r.data?.length!==1||signal.aborted)return null;
  const s=r.data[0],anchor=periodReviewAnchor(s,b,cam,Date.now(),true);
  const part=anchor&&eventPart(anchor,event);
  if(!part)return null;
  const panel=await loadRubiSessionPanel(principal,org,{id:s.id,siteId:s.site_id,cameraId:cam,
   sessionType:s.session_type},part.number);
  if(!panel||panel.state!=="available"||signal.aborted)return null;
  if(member){
   const live=await chapter();
   if(!live||live.id!==member.id||live.session_id!==s.id)return null;
  }
  if(signal.aborted||rubiDailyScope(org)?.scopeDigest!==c.scopeDigest)return null;
  return eventVideo(s.id,angle,part,panel);
 }catch{return null;}
}
