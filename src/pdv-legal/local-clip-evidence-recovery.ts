import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadLocalPdvCaptureGrants,localGrantMatches} from "@/src/pdv/local-receipt-clip-queue";
import {completeRecoveredPdvEvidence,recoveredEvidenceSelect,type ReadyRecoveryRow} from "./recovered-sale-evidence";
const uuid=/^[a-f0-9-]{36}$/i;
/** One recent candidate first, then the existing oldest-first queue. Never
 * allow very short/unrecoverable head entries to conceal newer footage. */
export function prioritizeReadyRecovery<T extends {id:string}>(newest:readonly T[],oldest:readonly T[]):T[]{
 const seen=new Set<string>(),result:T[]=[];
 for(const row of [...newest.slice(0,1),...oldest,...newest.slice(1)])if(!seen.has(row.id)){seen.add(row.id);result.push(row);}
 return result;
}
/** A bounded opt-in repair of missing visual submission, not reanalysis of
 * existing sessions. New evidence uses the same clip identity, quota and mask. */
export async function recoverLocalPdvEvidence(){
 if(process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED!=="true"||process.env.PDV_SALE_CLIPS_ENABLED!=="true"||process.env.PDV_TEMPORAL_API_ENABLED!=="true")return {status:"off"};
 const db=createAdminClient(),now=new Date().toISOString();
 const started=Date.now();let attempted=0,recovered=0;
 try{
  const accounts=await db.from("billing_accounts").select("organization_id,metadata")
    .eq("metadata->pdvCountingProfile->>enabled","true").eq("metadata->pdvCountingProfile->>mode","continuous_passage_v1").limit(11);
  if(accounts.error||!accounts.data||accounts.data.length>10)return {status:"unavailable"};
  for(const account of accounts.data){
   const profile=account.metadata?.pdvCountingProfile;
   if(!profile||!uuid.test(profile.cameraId??"")||!uuid.test(profile.moduleId??"")||!Number.isFinite(Date.parse(profile.effectiveFrom??"")))continue;
   const grants=(await loadLocalPdvCaptureGrants(db,{organizationId:account.organization_id,cameraIds:[profile.cameraId]})).filter(g=>g.moduleId===profile.moduleId);
   if(!grants.length)continue;
   // Prefer the current adaptive rollout instead of spending the bounded cycle
   // on stale pre-rollout footage. Legacy opted-in scopes keep their original start.
   const adaptive=account.metadata?.pdvAdaptiveVideoSampling;
   const from=adaptive?.version===1&&adaptive.enabled===true&&adaptive.cameraId===profile.cameraId&&adaptive.moduleId===profile.moduleId&&Number.isFinite(Date.parse(adaptive.effectiveFrom??""))?new Date(Math.max(Date.parse(profile.effectiveFrom),Date.parse(adaptive.effectiveFrom))).toISOString():profile.effectiveFrom;
   const candidates=()=>db.from("pdv_sale_clips").select(recoveredEvidenceSelect+",local_module_id,sale_id")
    .eq("organization_id",account.organization_id).eq("camera_id",profile.cameraId).eq("local_module_id",profile.moduleId)
    .eq("status","ready").eq("visual_submitted",false).not("content_sha256","is",null)
    .or("actual_duration_seconds.is.null,actual_duration_seconds.gte.1").gte("requested_start_at",from)
    .gt("expires_at",now).lte("next_attempt_at",now).lt("ready_at",new Date(Date.now()-120000).toISOString())
    ;
   const [oldest,recent]=await Promise.all([
    candidates().order("ready_at",{ascending:true}).order("id",{ascending:true}).limit(24),
    candidates().order("ready_at",{ascending:false}).order("id",{ascending:false}).limit(8),
   ]);
   if(oldest.error||recent.error)continue;
   const recentRows=(recent.data??[]) as unknown as ReadyRecoveryRow[];
   const olderRows=(oldest.data??[]) as unknown as ReadyRecoveryRow[];
   for(const clip of prioritizeReadyRecovery(recentRows,olderRows)){
    if(!localGrantMatches(grants,clip)||!grants.some(g=>g.agentId===clip.agent_id&&g.moduleId===clip.local_module_id))continue;
    // A tiny terminal fragment cannot be sampled. Skip it without starving other sales.
    const duration=Date.parse(clip.requested_end_at)-Date.parse(clip.requested_start_at);
    if(!Number.isFinite(duration)||duration<1000||duration>180000)continue;
    if(attempted>=3||Date.now()-started>=90000)return {status:recovered?"recovered":"deferred",attempted,recovered};
    attempted++;
    if(await completeRecoveredPdvEvidence(db,clip))recovered++;
   }
  }
  return {status:recovered?"recovered":attempted?"deferred":"idle",attempted,recovered};
 }catch{return {status:"unavailable"};}
}
