import type {SupabaseClient} from "@supabase/supabase-js";
import {createAdminClient} from "@/src/lib/supabase/admin";
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function expiredTemporalPaths(org:string,session:string,raw:unknown):string[]{
 if(!uuid.test(org)||!uuid.test(session)||!Array.isArray(raw)||raw.length<2||raw.length>64)throw new Error("pdv_temporal_retention_invalid");
 const paths=raw.map(f=>{
  if(!f||typeof f!=="object"||!uuid.test(f.evidenceId)||typeof f.sha256!=="string"||!/^[a-f0-9]{64}$/.test(f.sha256)||f.storagePath!==`${org}/${session}/${f.evidenceId}/${f.sha256}.jpg`)throw new Error("pdv_temporal_retention_invalid");
  return String(f.storagePath);
 });
 if(new Set(paths).size!==paths.length)throw new Error("pdv_temporal_retention_invalid");return paths;
}
/** Deletes expired private frames, including partial uploads. Never deletes the
 * quota/attempt ledger or touches ordinary monitoring buckets. */
export async function cleanupCurrentPdvTemporalFrames(admin?:SupabaseClient){
 const org=process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID;
 if(process.env.PDV_TEMPORAL_RETENTION_ENABLED!=="true"||!org||!uuid.test(org))return {status:"off",removed:0};
 const db=admin??createAdminClient(),now=Date.now(),signal=AbortSignal.timeout(60000);let removed=0;
 try{
  const rows=await db.from("pdv_temporal_upload_reservations").select("session_id,digest,frames").eq("organization_id",org).lt("created_at",new Date(now-86400000).toISOString()).is("frames_deleted_at",null).order("created_at").limit(500).abortSignal(signal);
  if(rows.error)throw new Error();
  for(const row of rows.data??[]){
   const active=await db.from("pdv_temporal_sessions").select("session_id").eq("organization_id",org).eq("session_id",row.session_id).gt("expires_at",new Date(now).toISOString()).abortSignal(signal).maybeSingle();
   if(active.error)throw new Error();if(active.data)continue;
   const paths=expiredTemporalPaths(org,row.session_id,row.frames);
   const deletion=await db.storage.from("pdv-temporal-frames").remove(paths);if(deletion.error)throw new Error();
   const marked=await db.from("pdv_temporal_upload_reservations").update({frames_deleted_at:new Date().toISOString()}).eq("organization_id",org).eq("session_id",row.session_id).eq("digest",row.digest).abortSignal(signal);
   if(marked.error)throw new Error();removed+=paths.length;
  }
  return {status:"completed",removed};
 }catch{return {status:"unavailable",removed};}
}
