import "server-only";
import {createClient} from "@/src/lib/supabase/server";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {rubiPanelConfig} from "./rubi-panel-config";
import {rubiPublicationConfig} from "./rubi-pair-publication-service";
import {rubiLiveBinding,rubiLiveCaptureScope} from "./rubi-visit-live-scope";
import {createRubiVisitAuthority} from "./rubi-visit-authority";
import {createRubiVisitCatalog} from "./rubi-visit-catalog";
import {openRubiAuthorityStore,openRubiCatalogStore,openRubiAssociationStore} from "./rubi-visit-r2-catalog-store";
import {indexRubiVisitStorage} from "./rubi-visit-r2";
import {periodReviewAnchor,periodPart,periodPartCount,periodReviewKey,readPeriodReview,projectPeriodReview,periodReviewUploadPlan,publishPeriodReview,PERIOD_REVIEW_MIN_MS,PERIOD_REVIEW_MAX_MS,type PeriodReviewAnchor} from "./rubi-period-review";
import type {PairClipInput} from "./rubi-pair-pilot";
type Config=NonNullable<ReturnType<typeof rubiPanelConfig>>;
type Grant=Parameters<typeof rubiPublicationConfig>[0];
const fields="id,organization_id,site_id,camera_id,session_type,status,started_at,ended_at,chapter_count";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const periodReviewEnabled=()=>process.env.MONITORIA_RUBI_SESSION_PANEL_ENABLED==="true"&&process.env.MONITORIA_RUBI_APPROXIMATE_PREVIEW_ENABLED==="true";
async function readAnchor(c:Config,id:string,signal:AbortSignal,internal:boolean){
 if(!UUID.test(id)||signal.aborted||!periodReviewEnabled())return null;
 const b=c.config.bindings,cam=c.config.scope[0].camera;
 // Only the native route uses admin after the exact authenticated daily
 // capability check; browser playback always reopens the period using RLS.
 const db=internal?createAdminClient():await createClient();
 const q=await db.from("operational_sessions").select(fields).eq("id",id).eq("organization_id",b.organizationId)
  .eq("site_id",b.siteId).eq("camera_id",cam).abortSignal(signal).maybeSingle();
 if(q.error||!q.data||signal.aborted)return null;
 return periodReviewAnchor(q.data,b,cam,Date.now(),true);
}
export const getRubiPeriodReviewAnchor=(c:Config,id:string,signal:AbortSignal)=>readAnchor(c,id,signal,false);
export async function withPeriodReviewAssociation<T>(c:Config,a:PeriodReviewAnchor,signal:AbortSignal,
 run:(entry:NonNullable<ReturnType<typeof readPeriodReview>>,fresh:(s:AbortSignal)=>Promise<boolean>)=>Promise<T>){
 const storage=openRubiAssociationStore(c.config.authority,signal);if(!storage)return null;
 try{
  const read=async(s:AbortSignal)=>{
   if(s.aborted||!periodReviewEnabled())return null;
   const row=await storage.store.read(periodReviewKey(c.scopeDigest,a),s);
   return row?readPeriodReview(row.body,c.scopeDigest,a,c.config.authorityPublicKeySpki,Date.now()):null;
  };
  const entry=await read(signal);if(!entry)return null;
  return await run(entry,async s=>(await read(s))?.revision===entry.revision&&!s.aborted);
 }catch{return null;}finally{storage.close();}
}
/** No new database queue. Closed periods are existing server-owned rows,
 * fetched solely within the authorized GERAL camera. Native worker keeps
 * receipt by revision, with bounded time window and cursor. */
export async function listRubiPeriodReviewJobs(grant:Grant,captureFrom:string,captureUntil:string,offset:number,outer:AbortSignal,parts=false){
 const c=rubiPublicationConfig(grant);if(!c||!periodReviewEnabled())return null;
 const admission=Date.parse(captureFrom),until=Date.parse(captureUntil),now=Date.now();
 if(!Number.isSafeInteger(admission)||!Number.isSafeInteger(until)||!Number.isSafeInteger(offset)||offset<0||offset>2000)return null;
 const {config}=c,b=config.bindings,cam=config.scope[0].camera,signal=AbortSignal.any([outer,AbortSignal.timeout(12000)]);
 const from=Math.max(admission,now-30*3600000);
 if(!await rubiLiveCaptureScope(config.scope,b,Math.min(now,until-1),signal))return null;
 const db=createAdminClient();
 const rows=await db.from("operational_sessions").select(fields).eq("organization_id",b.organizationId).eq("site_id",b.siteId).eq("camera_id",cam)
  .in("session_type",["visitor_stay","customer_service"]).in("status",["closed_by_inactivity","completed"])
  .gte("started_at",new Date(from).toISOString()).lte("ended_at",new Date(Math.min(now-10000,until)).toISOString())
  .order("started_at",{ascending:false}).order("id",{ascending:false}).range(offset,offset+15).abortSignal(signal);
 if(rows.error||!rows.data||signal.aborted)return null;
 const jobs=rows.data.flatMap(s=>{
  const a=periodReviewAnchor(s,b,cam,now,parts);
  if(!a)return [];
  const count=periodPartCount(a);
  return [{sessionId:a.id,revision:a.revision,start:new Date(a.fromMs).toISOString(),end:new Date(a.toMs).toISOString(),
   ...(count>1?{parts:count}:{})}];
 });
 return {ok:true,jobs,...(parts?{partsVersion:1}:{}),nextOffset:rows.data.length===16&&offset+16<=2000?offset+16:null};
}
export async function handleRubiPeriodReviewPair(grant:Grant,captureFrom:string,captureUntil:string,
 input:{sessionId:string;revision:string;part?:number;clips:readonly PairClipInput[]},complete:boolean,outer:AbortSignal){
 const c=rubiPublicationConfig(grant);if(!c||!periodReviewEnabled())return null;
 const {config}=c,signal=AbortSignal.any([outer,AbortSignal.timeout(80000)]),min=Date.parse(captureFrom),max=Date.parse(captureUntil);
 if(!Number.isSafeInteger(min)||!Number.isSafeInteger(max))return null;
 const parent=await readAnchor(c,input.sessionId,signal,true);
 if(!parent||parent.revision!==input.revision||parent.fromMs<Math.max(min,Date.now()-30*3600000)||parent.toMs>max)return null;
 const a=periodPart(parent,input.part);
 if(!a||a.toMs-a.fromMs<PERIOD_REVIEW_MIN_MS||a.toMs-a.fromMs>PERIOD_REVIEW_MAX_MS)return null;
 // Reject out-of-order publication even if a client skips its receipt journal.
 if(complete&&input.part!==undefined&&input.part>0){
  const previous=periodPart(parent,input.part-1);
  if(!previous||!await withPeriodReviewAssociation(c,previous,signal,async()=>true))return null;
 }
 const p=projectPeriodReview(a,config.bindings.organizationId,config.scope,input.clips,Date.now(),complete);if(!p)return null;
 const recheck=async()=>{
  if(signal.aborted||!periodReviewEnabled()||!rubiPublicationConfig(grant)||parent.fromMs<Date.now()-30*3600000||!await rubiLiveCaptureScope(config.scope,config.bindings,parent.fromMs,signal))return false;
  return (await readAnchor(c,parent.id,signal,true))?.revision===parent.revision;
 };
 if(!await recheck())return null;
 if(!complete)return periodReviewUploadPlan(p);
 const au=openRubiAuthorityStore(c.authority,signal,true),cat=openRubiCatalogStore(c.catalog,signal,true),assoc=openRubiAssociationStore(c.authority,signal,true);
 try{
  if(!au||!cat||!assoc)return null;
  const authority=createRubiVisitAuthority({enabled:true,scope:config.scope,bindings:config.bindings,publicKeySpki:config.authorityPublicKeySpki},au.store,rubiLiveBinding(config.scope,config.bindings),async()=>null);
  const catalog=createRubiVisitCatalog(config,cat.store,(e,s)=>indexRubiVisitStorage(config.media,e,s));
  if(!authority||!catalog)return null;
  return await publishPeriodReview(p,c.scopeDigest,c.key,config.authorityPublicKeySpki,authority,catalog,assoc.store,recheck,signal);
 }catch{return null;}finally{au?.close();cat?.close();assoc?.close();}
}
