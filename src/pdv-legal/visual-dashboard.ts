import {createAdminClient} from "@/src/lib/supabase/admin";
import {loadPdvSessionEvidence} from "./session-evidence";
import {sanitizeVisualResult,type SanitizedVisualResult} from "./visual-result";

/** A autorização da sessão e das evidências precede qualquer leitura privilegiada. */
type Dependencies={enabled:boolean;loadEvidence:typeof loadPdvSessionEvidence;admin:typeof createAdminClient};
export async function loadStoredVisualResult(organizationId:string,sessionId:string,deps?:Dependencies):Promise<SanitizedVisualResult|null>{
  if(!(deps?.enabled??process.env.PDV_VISUAL_WORKER_ENABLED==="true"))return null;
  const evidence=await (deps?.loadEvidence??loadPdvSessionEvidence)(organizationId,sessionId);
  if(!evidence||!evidence.clips.length)return null;
  try{
    const {data,error}=await (deps?.admin??createAdminClient)().from("pdv_visual_job_results")
      .select("result,created_at").eq("organization_id",organizationId)
      .eq("result->>sessionId",sessionId).eq("result->>cameraId",evidence.cameraId)
      .order("created_at",{ascending:false}).limit(20);
    if(error||!data)return null;
    const scope={organizationId,sessionId,cameraId:evidence.cameraId,zoneId:evidence.zoneId,
      branchId:evidence.branchId,terminalId:evidence.terminalId,evidenceIds:evidence.clips.map(c=>c.assetId)};
    for(const row of data){
      try{return sanitizeVisualResult(row.result,scope);}catch{/* Outra sessão ou evidência revogada não aparece. */}
    }
    return null;
  }catch{return null;}
}
