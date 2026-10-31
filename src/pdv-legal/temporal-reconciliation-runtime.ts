import {atomicCrossZoneRead,restrictCrossZoneReconciliation,type CrossZoneWindow} from "./cross-zone-continuity";
import type {SupabaseClient} from "@supabase/supabase-js";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {authorizeTemporalIngestion} from "./temporal-ingestion";
import {pdvTemporalSequenceSchema} from "./temporal-sequence";
import {computeCurrentTemporalReconciliation,type TemporalReconciliationContext} from "./temporal-reconciliation";
import type {VisualQueueRpc} from "./visual-queue";
/** Storage callback keeps the orchestrator testable without any AI dependency.
 * Every rerun reads the latest sale snapshot and reuses the stored visual. */
export async function recheckCurrentTemporalSession(input:{enabled:boolean;organizationId:string;sessionId:string;sequence:unknown;rpc:VisualQueueRpc;authorize:(sequence:ReturnType<typeof pdvTemporalSequenceSchema.parse>)=>Promise<boolean>;now?:()=>number}){
 if(!input.enabled)return {status:"off" as const};
 try{
  const requested=pdvTemporalSequenceSchema.parse(input.sequence);
  if(requested.organizationId!==input.organizationId||requested.sessionId!==input.sessionId||!await input.authorize(requested))return {status:"denied" as const};
  const loaded=await input.rpc("pdv_temporal_load_reconciliation_v2",{p_org:input.organizationId,p_session:input.sessionId});
  const envelope=loaded.data as {fingerprint?:unknown;context?:TemporalReconciliationContext & {crossZone?:unknown}}|null;
  if(loaded.error||!envelope||typeof envelope.fingerprint!=="string"||!/^[a-f0-9]{32}$/.test(envelope.fingerprint)||!envelope.context)return {status:"unavailable" as const};
  const sequence=pdvTemporalSequenceSchema.parse(envelope.context.sequence);
  if(sequence.organizationId!==input.organizationId||sequence.sessionId!==input.sessionId||!await input.authorize(sequence))return {status:"denied" as const};
  const snapshot=atomicCrossZoneRead(envelope.context.crossZone,sequence),peers=snapshot?.peers??null;
  if(peers)for(const peer of peers){const parsed=pdvTemporalSequenceSchema.safeParse(peer.sequence);if(!parsed.success||parsed.data.organizationId!==input.organizationId||!await input.authorize(parsed.data))return {status:"denied" as const};}
  const now=(input.now??Date.now)();
  // Existing SQL fingerprint covers only same-terminal peers: cross-zone
  // quantitative association remains blocked until a reviewed atomic snapshot.
  const result=restrictCrossZoneReconciliation(computeCurrentTemporalReconciliation(envelope.context,now),{sequence,frames:envelope.context.frames,timing:envelope.context.timing,zone:envelope.context.zone},snapshot,now);
  if(!await input.authorize(sequence))return {status:"denied" as const};
  const committed=await input.rpc("pdv_temporal_commit_reconciliation_v2",{p_org:input.organizationId,p_session:input.sessionId,p_context_digest:envelope.fingerprint,p_result:result});
  return !committed.error&&committed.data===true?{status:"reconciled" as const,result}:{status:"changed" as const};
 }catch{return {status:"unavailable" as const};}
}
export async function runCurrentPdvTemporalReconciliationCycle(admin?:SupabaseClient){
 const org=process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID;
 if(process.env.PDV_TEMPORAL_API_ENABLED!=="true"||process.env.PDV_TEMPORAL_RECONCILIATION_ENABLED!=="true"||!org)return {status:"off" as const};
 const db=admin??createAdminClient(),signal=AbortSignal.timeout(15000),now=Date.now();
 const rpc=async(name:string,args:Record<string,unknown>)=>{const r=await db.rpc(name,args).abortSignal(signal);return {data:r.data,error:r.error};};
 try{
  const rows=await db.from("pdv_temporal_sessions").select("session_id,sequence").eq("organization_id",org).eq("state","done").gt("expires_at",new Date(now).toISOString()).lte("reconciliation_after",new Date(now).toISOString()).order("reconciliation_after").order("created_at").limit(5).abortSignal(signal);
  if(rows.error)return {status:"unavailable" as const};
  let reconciled=0;
  for(const row of rows.data??[]){
   if(signal.aborted)break;
   const result=await recheckCurrentTemporalSession({enabled:true,organizationId:org,sessionId:row.session_id,sequence:row.sequence,rpc,authorize:s=>authorizeTemporalIngestion(db,s)});
   if(result.status==="reconciled"){reconciled++;continue;}
   // A revoked or malformed oldest session cannot starve later purchases.
   await db.from("pdv_temporal_sessions").update({reconciliation_after:new Date(now+300000).toISOString()}).eq("organization_id",org).eq("session_id",row.session_id).eq("state","done").abortSignal(signal);
  }
  return {status:reconciled?"reconciled" as const:rows.data?.length?"unavailable" as const:"idle" as const,reconciled};
 }catch{return {status:"unavailable" as const};}
}
