import type {SupabaseClient} from "@supabase/supabase-js";
import type {PdvTemporalSequence} from "./temporal-sequence";
import {pdvGeometryForScope} from "./media-geometry";
import {pdvModulePolicy} from "./module-policy";

/** Opt-in is scoped to a single authorized camera and integration module.
 * The default path is unchanged. This only selects analysis policy; it cannot
 * authorize evidence, modify entitlements, or acquire additional paid permits. */
export function continuousCountingEnabled(metadata:unknown,sequence:Pick<PdvTemporalSequence,"cameraId"|"localReceipt"|"startedAt">):boolean{
 if(!metadata||typeof metadata!=="object"||Array.isArray(metadata))return false;
 const v=pdvModulePolicy(metadata,sequence.localReceipt?.moduleId,sequence.cameraId)?.pdvCountingProfile;
 if(!v||typeof v!=="object"||Array.isArray(v))return false;
 const profile=v as Record<string,unknown>;
 if(profile.mode!=="continuous_passage_v1"||profile.enabled!==true||
   typeof profile.effectiveFrom!=="string"||!Number.isFinite(Date.parse(profile.effectiveFrom)))return false;
 return !!sequence.localReceipt&&profile.cameraId===sequence.cameraId&&profile.moduleId===sequence.localReceipt.moduleId&&
   Date.parse(sequence.startedAt)>=Date.parse(profile.effectiveFrom);
}
export async function loadContinuousCountingProfile(db:Pick<SupabaseClient,"from">,sequence:PdvTemporalSequence):Promise<boolean>{
 if(!sequence.localReceipt)return false;
 const {data,error}=await db.from("billing_accounts").select("metadata")
   .eq("organization_id",sequence.organizationId).abortSignal(AbortSignal.timeout(3000)).maybeSingle();
 return !error&&continuousCountingEnabled(data?.metadata,sequence);
}

/** Geometry is presentation-only and never grants analysis or camera access. */
export async function loadPdvMediaGeometry(db:Pick<SupabaseClient,"from">,sequence:PdvTemporalSequence){
 if(!sequence.localReceipt)return undefined;
 const {data,error}=await db.from("billing_accounts").select("metadata")
   .eq("organization_id",sequence.organizationId).abortSignal(AbortSignal.timeout(3000)).maybeSingle();
 return error?undefined:pdvGeometryForScope(data?.metadata,sequence);
}
