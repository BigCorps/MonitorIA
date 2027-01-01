import "server-only";
import {getAuthenticatedUser} from "@/src/lib/auth";
import {getCurrentOrganization} from "@/src/lib/dashboard-data";
import {createClient} from "@/src/lib/supabase/server";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {rubiDailyScope} from "./rubi-daily-review-service";
import {rubiLiveCaptureScope,rubiLivePrincipal} from "./rubi-visit-live-scope";
import {rubiPanelUnavailable} from "./rubi-visit-catalog-service";
import {matchRescues,rescueId,rescueDay,rescueEnd,rescueTTL,type Window} from "./rubi-rescue";
import {approvedRescue} from "./rubi-rescue-proof";
import {listRescueObjects,verifiedFragment} from "./rubi-rescue-r2";
import {rescueRange,rescueResponse} from "./rubi-rescue-range";

import {inScope,matchEventRescues,type RescueRow,type VisibleEvent} from "./rubi-rescue-media";

const iso=(ms:number)=>new Date(ms).toISOString();
async function authorize(signal:AbortSignal,eventId?:string){
 const now=Date.now();
 if(now<rescueEnd||now>=rescueEnd+rescueTTL||signal.aborted)return null;
 const user=await getAuthenticatedUser();
 if(!user)return null;
 const org=await getCurrentOrganization(user.id);
 if(!org)return null;
 const c=rubiDailyScope(org.id);
 if(!c||!c.preview)return null;
 const {scope,bindings}=c.config,cam=scope[1].camera;
 const until=await rubiLivePrincipal(org.id)(user.id,signal);
 if(!until||until<=Date.now())return null;
 const rights=await rubiLiveCaptureScope(scope,bindings,rescueDay,signal);
 if(!rights||rights<=Date.now()||signal.aborted)return null;
 const db=await createClient();
 // RLS has to admit the source event, including on every seek.
 let query=db.from("events").select("id,expires_at").eq("organization_id",org.id)
  .eq("site_id",bindings.siteId).eq("camera_id",cam).gte("started_at",iso(rescueDay))
  .lt("started_at",iso(rescueEnd)).gt("expires_at",iso(now)).is("deleted_at",null);
 if(eventId)query=query.eq("id",eventId);
 const visible=await query.limit(301).abortSignal(signal);
 if(visible.error||!visible.data||visible.data.length>300||!visible.data.length||signal.aborted)return null;
 const expires=new Map(visible.data.map(v=>[v.id,Date.parse(v.expires_at)] as const));
 const keys=[...expires.keys()];
 // Pending and failed requests may be hidden under RLS. Resolve only the
 // exact technical windows of already authorized events, never any asset URL.
 const admin=createAdminClient();
 const windows:Window[]=[];
 for(let i=0;i<keys.length;i+=60){
  const rows=await admin.from("clip_generation_requests").select("event_id,clip_starts_at,clip_ends_at")
   .eq("organization_id",org.id).eq("camera_id",cam).in("event_id",keys.slice(i,i+60))
   .in("status",["failed","pending"]).limit(121).abortSignal(signal);
  if(rows.error||!rows.data||rows.data.length>=121||signal.aborted)return null;
  for(const row of rows.data){
   const lifetime=expires.get(row.event_id);
   if(!lifetime||lifetime<=Date.now())continue;
   windows.push({eventId:row.event_id,fromMs:Date.parse(row.clip_starts_at),
    toMs:Date.parse(row.clip_ends_at),expires:lifetime});
  }
 }
 return {c,org:org.id,principal:user.id,windows,until:Math.min(until,rights)};
}

type Bounds={a:number;b:number};
async function resolve(signal:AbortSignal,eventId?:string,focus?:Bounds){
 const access=await authorize(signal,eventId);
 if(!access)return null;
 const {c}=access;
 const windows=focus?access.windows.filter(w=>w.fromMs<focus.b&&w.toMs>focus.a):access.windows;
 const objects=windows.length?await listRescueObjects(c.config.media,c.scopeDigest):[];
 if(signal.aborted||access.until<=Date.now())return null;
 const matches=matchRescues(c.scopeDigest,windows,objects,approvedRescue,Date.now());
 return {...access,matches};
}

// Called only by server components. Never return the daily catalog to the
// browser. Use the authenticated organization again inside resolve on every read.
export async function loadScopedRescues(org:string,focus?:Bounds,eventId?:string):Promise<readonly RescueRow[]>{
 try{
  const configured=rubiDailyScope(org);
  if(!configured?.preview)return [];
  const signal=AbortSignal.timeout(11000);
  if(focus&&(!Number.isSafeInteger(focus.a)||!Number.isSafeInteger(focus.b)||focus.a>=focus.b))return [];
  const access=await resolve(signal,eventId,focus);
  if(!access||access.org!==org||access.c.scopeDigest!==configured.scopeDigest)return [];
  const {principal,c,until,matches}=access;
  const fresh=await rubiLivePrincipal(org)(principal,signal);
  if(!fresh||fresh<=Date.now()||signal.aborted||until<=Date.now()||
    rubiDailyScope(org)?.scopeDigest!==c.scopeDigest)return [];
  return matches.filter(x=>x.until>Date.now()).map(x=>x.info);
 }catch{return [];}
}

export async function loadEventRescues(org:string,events:readonly VisibleEvent[]){
 const empty=new Map<string,RescueRow[]>();
 try{
  if(!events.length||events.length>50)return empty;
  const cfg=rubiDailyScope(org);
  if(!cfg?.preview)return empty;
  const {scope,bindings}=cfg.config;
  const cameras={site:bindings.siteId,general:scope[0].camera,checkout:scope[1].camera};
  if(!events.some(e=>inScope(e,cameras)))return empty;
  const event=events.length===1?events[0]:undefined;
  const exact=event?.cameraId===cameras.checkout?event.id:undefined;
  const focus=event&&!exact?{a:Date.parse(event.startedAt),b:Date.parse(event.endedAt??"")}:undefined;
  return matchEventRescues(events,cameras,await loadScopedRescues(org,focus,exact));
 }catch{return empty;}
}

export async function serveRubiRescue(request:Request,{eventId,index}:{eventId:string;index:string}){
 try{
  const site=request.headers.get("sec-fetch-site");
  if(!rescueId.test(eventId)||!/^[12]$/.test(index)||!["HEAD","GET"].includes(request.method)||
    new URL(request.url).search||site&&site!=="same-origin"&&site!=="none")return rubiPanelUnavailable();
  const signal=AbortSignal.any([request.signal,AbortSignal.timeout(42000)]);
  const access=await resolve(signal,eventId);
  const chosen=access?.matches.find(x=>x.info.eventId===eventId&&x.info.index===Number(index));
  if(!access||!chosen)return rubiPanelUnavailable();
  const {object}=chosen;
  const range=rescueRange(request,object.size);
  const until=Math.min(chosen.until,access.until);
  if(!range||request.method==="HEAD")return rescueResponse(request,object.size,range,null,until);
  const bytes=await verifiedFragment(access.c.config.media,access.c.scopeDigest,access.principal,object,until);
  // The user, grant, event visibility or request may have changed during
  // the download. Validate the same immutable commitment before any bytes.
  const fresh=await authorize(signal,eventId);
  if(!fresh||fresh.org!==access.org||fresh.principal!==access.principal||
    fresh.c.scopeDigest!==access.c.scopeDigest||!fresh.windows.some(w=>w.eventId===eventId&&
     w.fromMs===chosen.info.fromMs&&w.toMs===chosen.info.toMs&&w.expires>=chosen.until)||
    signal.aborted||Math.min(until,fresh.until)<=Date.now())return rubiPanelUnavailable();
  return rescueResponse(request,object.size,range,bytes,Math.min(until,fresh.until));
 }catch{return rubiPanelUnavailable();}
}
