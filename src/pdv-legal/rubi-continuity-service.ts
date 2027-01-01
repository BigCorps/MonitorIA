import "server-only";
import {createClient} from "@/src/lib/supabase/server";
import {rubiDailyScope} from "./rubi-daily-review-service";
import {rubiLiveCaptureScope,rubiLivePrincipal} from "./rubi-visit-live-scope";
import {collectContext,reviewSlice,type Slice,type Evidence} from "./rubi-continuity";

// Call only with closed server-loaded segments or the settled timestamps
// returned by outsideCheckout. No client endpoint, signed URLs or new media.
export async function loadReviewContext(principal:string,org:string,day:string,windows:readonly Slice[]){
 if(!windows.length)return [];
 const c=rubiDailyScope(org);
 if(!c||windows.length>20)return null;
 const {scope,bindings}=c.config;
 const now=Date.now(),parts:Slice[]=[];
 for(const w of windows){
  const slice=reviewSlice(day,w.a,w.b,now);
  if(!slice)return null;
  parts.push(slice);
 }
 const {siteId:site}=bindings,general=scope[0].camera,checkout=scope[1].camera;
 const cameras=[general,checkout],signal=AbortSignal.timeout(6500);
 const iso=(n:number)=>new Date(n).toISOString();
 try{
  const principalCheck=rubiLivePrincipal(org);
  if(!await principalCheck(principal,signal))return null;
  const floor=Math.min(...parts.map(p=>p.a));
  const until=await rubiLiveCaptureScope(scope,bindings,floor,signal);
  if(!until||until<=Date.now())return null;
  const db=await createClient();
  // Narrow query for the visible windows only. The tiny pad finds clips
  // whose recording starts before or runs past the event boundary.
  const ranges=parts.map(p=>"and(started_at.lte."+iso(p.b+5000)+",ended_at.gte."+iso(p.a-5000)+")").join(",");
  const ev=await db.from("events").select("id,organization_id,site_id,camera_id,started_at,ended_at,deleted_at,expires_at")
   .eq("organization_id",org).eq("site_id",site).in("camera_id",cameras)
   .is("deleted_at",null).gt("expires_at",iso(now)).or(ranges).limit(121).abortSignal(signal);
  if(ev.error||!ev.data||ev.data.length>120||signal.aborted)return null;
  if(!ev.data.length)return parts.map(()=>[] as Evidence[]);
  const ids=ev.data.map(row=>row.id);
  const [assets,requests]=await Promise.all([
   db.from("storage_assets").select("id,organization_id,camera_id,event_id,kind,status,mime_type,byte_size,captured_at,expires_at,deleted_at")
    .eq("organization_id",org).in("camera_id",cameras).in("event_id",ids)
    .in("kind",["event_keyframe","analysis_frame","preserved_clip"]).eq("status","ready")
    .gt("expires_at",iso(now)).is("deleted_at",null).limit(1000).abortSignal(signal),
   db.from("clip_generation_requests").select("organization_id,camera_id,event_id,status,storage_asset_id,clip_starts_at,clip_ends_at")
    .eq("organization_id",org).in("camera_id",cameras).in("event_id",ids).eq("status","ready").limit(1000).abortSignal(signal),
  ]);
  if(assets.error||requests.error||!assets.data||!requests.data||assets.data.length>=1000||requests.data.length>=1000||signal.aborted)return null;
  if(!await principalCheck(principal,signal)||signal.aborted||until<=Date.now()||rubiDailyScope(org)?.scopeDigest!==c.scopeDigest)return null;
  const checked=Date.now();
  return parts.map(slice=>collectContext({org,site,general,checkout},slice,ev.data,assets.data,requests.data,checked));
 }catch{return null;}
}
