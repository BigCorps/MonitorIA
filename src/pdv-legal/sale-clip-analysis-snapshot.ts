import type {SupabaseClient} from "@supabase/supabase-js";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {pdvTemporalSequenceSchema} from "./temporal-sequence";
import {LEGACY_PDV_GENERIC_SUMMARY,OLD_PDV_NARRATIVE_PREFIX,summarizePdvTemporalObservation} from "./sale-evidence-presentation";
import {parseStoredTemporalVisual} from "./temporal-storage";
/** Snapshot the *sanitized* AI interpretation alongside the receipt before
 * the 24-hour temporal JPEG lease expires. Never store raw model prompts,
 * billing, private JPEGs, provider responses or customer identities here.
 */
export async function snapshotPdvSaleAnalysis(admin?:SupabaseClient){
 if(process.env.PDV_SALE_CLIPS_ENABLED!=="true")return {status:"off",saved:0};
 const org=process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID;
 if(!org||!/^[a-f0-9-]{36}$/i.test(org))return {status:"off",saved:0};
 const db=admin??createAdminClient();let saved=0;
 try{
  const now=new Date().toISOString();
  const [fresh,legacy,firstVersion]=await Promise.all([
   db.from("pdv_sale_clips")
    .select("id,camera_id,zone_id,branch_code,terminal_id,analysis_summary")
    .eq("organization_id",org).eq("status","ready")
    .eq("visual_submitted",true).is("analysis_saved_at",null)
    .gt("expires_at",now)
    .order("created_at",{ascending:true}).limit(40),
   // Existing pilots saved a generic one-liner despite OpenAI providing
   // structured trajectories. Upgrade these while the 24h source is still
   // accessible, without making any additional paid AI request.
   db.from("pdv_sale_clips")
    .select("id,camera_id,zone_id,branch_code,terminal_id,analysis_summary")
    .eq("organization_id",org).eq("status","ready")
    .eq("visual_submitted",true).eq("analysis_state","analyzed")
    .eq("analysis_summary",LEGACY_PDV_GENERIC_SUMMARY)
    .gte("created_at",new Date(Date.now()-23*3600_000).toISOString())
    .gt("expires_at",now)
    .order("created_at",{ascending:false}).limit(8),
   // The first contextual presenter used an ellipsis when over 500 chars.
   // Reformat those summaries into complete sentences from the SAME stored
   // OpenAI observation. Prefix matching prevents repeat writes on later runs.
   db.from("pdv_sale_clips")
    .select("id,camera_id,zone_id,branch_code,terminal_id,analysis_summary")
    .eq("organization_id",org).eq("status","ready")
    .eq("visual_submitted",true).eq("analysis_state","analyzed")
    .like("analysis_summary",OLD_PDV_NARRATIVE_PREFIX+"%")
    .gte("created_at",new Date(Date.now()-23*3600_000).toISOString())
    .gt("expires_at",now)
    .order("created_at",{ascending:false}).limit(8),
  ]);
  if(fresh.error||!fresh.data)return {status:"unavailable",saved};
  const rows=[...fresh.data,...(legacy.error?[]:legacy.data??[]),...(firstVersion.error?[]:firstVersion.data??[])];
  for(const clip of rows){
   const upgrading=clip.analysis_summary===LEGACY_PDV_GENERIC_SUMMARY||
    (typeof clip.analysis_summary==="string"&&clip.analysis_summary.startsWith(OLD_PDV_NARRATIVE_PREFIX));
   const updateClip=(values:Record<string,unknown>)=>{
    const q=db.from("pdv_sale_clips").update(values)
     .eq("id",clip.id).eq("organization_id",org).eq("status","ready");
    return upgrading?q.eq("analysis_summary",clip.analysis_summary):q.is("analysis_saved_at",null);
   };
   const result=await db.from("pdv_temporal_sessions").select("session_id,sequence,state,visual")
    .eq("organization_id",org).eq("session_id",clip.id).eq("camera_id",clip.camera_id)
    .maybeSingle();
   if(result.error||!result.data||
      (result.data.state!=="done"&&result.data.state!=="exhausted"))continue;
   const sequence=pdvTemporalSequenceSchema.safeParse(result.data.sequence);
   if(!sequence.success||sequence.data.sessionId!==clip.id||
     sequence.data.organizationId!==org||sequence.data.cameraId!==clip.camera_id||
     sequence.data.zoneId!==clip.zone_id||sequence.data.branchId!==clip.branch_code||
     sequence.data.terminalId!==String(clip.terminal_id).toUpperCase())continue;
   if(result.data.state==="exhausted"||!result.data.visual){
     const failed=await updateClip({
       analysis_state:"inconclusive",
       analysis_summary:"A análise automática não foi concluída. Confira o vídeo original.",
       analysis_saved_at:new Date().toISOString(),
       updated_at:new Date().toISOString(),
     }).select("id").maybeSingle();
     if(!failed.error&&failed.data)saved++;
     continue;
   }
   let visual:ReturnType<typeof parseStoredTemporalVisual>;
   try{visual=parseStoredTemporalVisual(result.data.visual);}catch{continue;}
   const interpretation=summarizePdvTemporalObservation(visual.analysis.result);
   const analyzed=visual.analysis.status==="completed"&&!!interpretation;
   const summary=analyzed?interpretation!.description:
     "A análise automática não foi conclusiva; confira o vídeo do atendimento.";
   const savedRow=await updateClip({
     analysis_state:analyzed?"analyzed":"inconclusive",
     analysis_summary:summary,analysis_movements:interpretation?.movements??[],
     analysis_saved_at:new Date().toISOString(),updated_at:new Date().toISOString(),
   }).select("id").maybeSingle();
   if(!savedRow.error&&savedRow.data)saved++;
  }
  return {status:"completed",saved};
 }catch{return {status:"unavailable",saved};}
}
