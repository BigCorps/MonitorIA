import type {createClient} from "@/src/lib/supabase/server";
import type {PeriodReviewAnchor} from "./rubi-period-review";

type Window=Pick<PeriodReviewAnchor,"id"|"fromMs"|"toMs">;
type Scope=Readonly<{org:string;site:string;camera:string}>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One RLS read of JPEG metadata for the displayed page. Use the whole
 * canonical period, even when only part one of its clip has been signed.
 * A thumbnail is context, never evidence of a particular purchase. */
export async function readRubiCheckoutThumbnails(db:Awaited<ReturnType<typeof createClient>>,
 scope:Scope,rows:readonly Window[],signal:AbortSignal){
 const result=new Map<string,string>(),now=Date.now();
 if(signal.aborted||!rows.length||rows.length>20||rows.some(r=>!Number.isSafeInteger(r.fromMs)||
  !Number.isSafeInteger(r.toMs)||r.fromMs<=0||r.fromMs>=r.toMs||r.toMs>now))return result;
 const iso=(ms:number)=>new Date(ms).toISOString();
 // Only ISO values generated from validated server timestamps enter the filter.
 const ranges=rows.map(r=>"and(captured_at.gte."+iso(r.fromMs)+",captured_at.lt."+iso(r.toMs)+")");
 const {data,error}=await db.from("storage_assets")
  .select("id,captured_at,kind,mime_type,expires_at,events!storage_assets_event_id_fkey!inner(expires_at)")
  .eq("organization_id",scope.org).eq("camera_id",scope.camera)
  .eq("status","ready").is("deleted_at",null).gt("expires_at",iso(now))
  .in("kind",["event_keyframe","analysis_frame"]).eq("mime_type","image/jpeg")
  .eq("events.organization_id",scope.org).eq("events.camera_id",scope.camera).eq("events.site_id",scope.site)
  .is("events.deleted_at",null).gt("events.expires_at",iso(now))
  .or(ranges.join(",")).order("captured_at").order("id").limit(1000).abortSignal(signal);
 if(error||!data||signal.aborted)return result;
 const checked=Date.now();
 const photos=data.flatMap(f=>{
  const event:unknown=f.events;
  if(typeof f.id!=="string"||!uuid.test(f.id)||f.mime_type!=="image/jpeg"||
   !["event_keyframe","analysis_frame"].includes(f.kind)||!(Date.parse(f.expires_at)>checked)||
   !event||typeof event!=="object"||!("expires_at" in event)||typeof event.expires_at!=="string"||
   !(Date.parse(event.expires_at)>checked))return [];
  return [{id:f.id as string,at:Date.parse(f.captured_at),key:f.kind==="event_keyframe"}];
 });
 for(const row of rows){
  const center=row.fromMs+(row.toMs-row.fromMs)/2;
  const best=photos.filter(p=>p.at>=row.fromMs&&p.at<row.toMs)
   .sort((a,b)=>Math.abs(a.at-center)-Math.abs(b.at-center)||Number(b.key)-Number(a.key)||a.id.localeCompare(b.id))[0];
  if(best)result.set(row.id,best.id);
 }
 return result;
}
