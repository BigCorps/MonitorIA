import type {SupabaseClient} from "@supabase/supabase-js";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {pdvTemporalSequenceSchema,pdvTemporalObservationSchema} from "./temporal-sequence";
import {parseStoredTemporalVisual} from "./temporal-storage";
const labels:Record<string,string>={
  presented:"Objeto possivelmente apresentado no balcão",
  bagged:"Objeto possivelmente colocado na área de saída",
  returned:"Objeto possivelmente devolvido",
  occluded:"Objeto encoberto durante a movimentação",
};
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
  const rows=await db.from("pdv_sale_clips")
   .select("id,camera_id,zone_id,branch_code,terminal_id")
   .eq("organization_id",org).eq("status","ready")
   .eq("visual_submitted",true).is("analysis_saved_at",null)
   .gt("expires_at",new Date().toISOString())
   .order("created_at",{ascending:true}).limit(40);
  if(rows.error||!rows.data)return {status:"unavailable",saved};
  for(const clip of rows.data){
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
     const failed=await db.from("pdv_sale_clips").update({
       analysis_state:"inconclusive",
       analysis_summary:"A análise automática não foi concluída. Confira o vídeo original.",
       analysis_saved_at:new Date().toISOString(),
       updated_at:new Date().toISOString(),
     }).eq("id",clip.id).eq("organization_id",org).eq("status","ready")
       .is("analysis_saved_at",null).select("id").maybeSingle();
     if(!failed.error&&failed.data)saved++;
     continue;
   }
   let visual:ReturnType<typeof parseStoredTemporalVisual>;
   try{visual=parseStoredTemporalVisual(result.data.visual);}catch{continue;}
   const observation=pdvTemporalObservationSchema.safeParse(visual.analysis.result);
   const movements=observation.success?
    [...new Set(observation.data.tracks.flatMap(t=>t.movements
      .map(m=>labels[m.movement]??"Movimento visual provável")))].slice(0,8):[];
   const analyzed=visual.analysis.status==="completed"&&observation.success;
   const summary=analyzed?(movements.length
     ?"A câmera identificou possíveis movimentos de objetos durante esta venda. Confira a gravação antes de concluir."
     :"A câmera foi analisada, mas não identificou movimentações de produtos com segurança.")
     :"A análise automática não foi conclusiva; confira o vídeo do atendimento.";
   const savedRow=await db.from("pdv_sale_clips").update({
     analysis_state:analyzed?"analyzed":"inconclusive",
     analysis_summary:summary,analysis_movements:movements,
     analysis_saved_at:new Date().toISOString(),updated_at:new Date().toISOString(),
   }).eq("id",clip.id).eq("organization_id",org).eq("status","ready")
    .is("analysis_saved_at",null).select("id").maybeSingle();
   if(!savedRow.error&&savedRow.data)saved++;
  }
  return {status:"completed",saved};
 }catch{return {status:"unavailable",saved};}
}
