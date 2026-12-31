import "server-only";
import {createHash} from "node:crypto";
import {periodReviewAnchor} from "./rubi-period-review";
import {loadRubiSessionPanel} from "./rubi-panel-service";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {createClient} from "@/src/lib/supabase/server";
import {rubiDailyScope,rubiLocalDay} from "./rubi-daily-review-service";
import {linkedReviewState,type parseLinkedDecision,type SaveResult} from "./rubi-human-review";

type Config=NonNullable<ReturnType<typeof rubiDailyScope>>;
type Subject={id:string;startedAt:string;endedAt:string;status:string;sessionType:string;chapterCount:number};
type Submission=NonNullable<ReturnType<typeof parseLinkedDecision>>;
async function call(c:Config,actor:string,subject:Subject,day:string,signal:AbortSignal,save?:Submission){
 const b=c.config.bindings;
 const anchor=periodReviewAnchor({
  id:subject.id,organization_id:b.organizationId,site_id:b.siteId,camera_id:c.config.scope[0].camera,
  started_at:subject.startedAt,ended_at:subject.endedAt,session_type:subject.sessionType,
  status:subject.status,chapter_count:subject.chapterCount,
 },b,c.config.scope[0].camera,Date.now(),true);
 if(!anchor||signal.aborted)return null;
 const scope=createHash("sha256").update(c.scopeDigest+":"+anchor.revision).digest("hex");
 const {data,error}=await createAdminClient().rpc("rubi_period_human_review_v3",{
  p_org:b.organizationId,p_site:b.siteId,p_general:c.config.scope[0].camera,p_checkout:c.config.scope[1].camera,
  p_module:b.moduleId,p_terminal:b.terminalId,p_profile:b.cameras[0].profileId,p_scope:scope,
  p_actor:actor,p_session:subject.id,p_day:day,p_start:subject.startedAt,p_end:subject.endedAt,
  p_expected:save?.source??null,p_version:save?.version??null,p_decision:save?.decision??null,p_units:save?.units??null,
  p_links:save?.links??null,p_comparable:save?.comparable??false,
  p_taken:save?.taken??null,p_returned:save?.returned??null,
 }).abortSignal(signal);
 return error||signal.aborted?null:data;
}

// Called only from the server detail after RLS, live identity and the private
// player have authorized this session. No background work or request per list card.
export async function readHumanPeriodReview(actor:string,org:string,session:Subject&{siteId:string;cameraId:string;chapters:readonly unknown[]},day:string){
 try{
  const c=rubiDailyScope(org);
  if(!c||session.chapters.length!==session.chapterCount||session.siteId!==c.config.bindings.siteId||session.cameraId!==c.config.scope[0].camera)return null;
  const parsed=linkedReviewState.safeParse(await call(c,actor,session,day,AbortSignal.timeout(4000)));
  return parsed.success?parsed.data:null;
 }catch{return null;}
}

// Re-open the current RLS-visible session on write. Scope, actor and dates
// come from the live server context, never the form. The database verifies
// the exact evidence and entire report revision again inside the transaction.
export async function saveHumanPeriodReview(actor:string,org:string,input:Submission):Promise<SaveResult>{
 try{
  const c=rubiDailyScope(org);if(!c)return "unavailable";
  const b=c.config.bindings,signal=AbortSignal.timeout(10000);
  const client=await createClient();
  const row=await client.from("operational_sessions").select("id,started_at,ended_at,status,session_type,chapter_count")
   .eq("id",input.session).eq("organization_id",org).eq("site_id",b.siteId).eq("camera_id",c.config.scope[0].camera)
   .in("session_type",["customer_service","visitor_stay"]).in("status",["completed","closed_by_inactivity"])
   .abortSignal(signal).maybeSingle();
  const s=row.data;
  if(row.error||!s||!s.ended_at||signal.aborted)return "unavailable";
  // The same private player enforces live identity, scope and media access
  // again on submit. No footage is fetched or stored by the review.
  const panel=await loadRubiSessionPanel(actor,org,{
   id:s.id,cameraId:c.config.scope[0].camera,siteId:b.siteId,sessionType:s.session_type,
  },input.part);
  if(panel?.state!=="available"||(panel.segment?.number??1)!==input.part||signal.aborted)return "unavailable";
  const day=rubiLocalDay(new Date(s.started_at));
  const subject={id:s.id,startedAt:s.started_at,endedAt:s.ended_at,
   sessionType:s.session_type,status:s.status,chapterCount:s.chapter_count};
  if(!input.links.length){
   const current=linkedReviewState.safeParse(await call(c,actor,subject,day,signal));
   if(!current.success)return "unavailable";
   if(current.data.source!==input.source||current.data.version!==input.version)return "conflict";
   if(Boolean(current.data.links.length)!==input.removeLinks)return "invalid";
  }
  const result=await call(c,actor,subject,day,signal,input);
  return result?.state==="saved"?"saved":result?.state==="conflict"?"conflict":result?.state==="claimed"?"claimed":"unavailable";
 }catch{return "unavailable";}
}
