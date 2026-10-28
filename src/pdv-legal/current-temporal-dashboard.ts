import {createAdminClient} from "@/src/lib/supabase/admin";
import {getPdvPilotAdminScope} from "./pilot-access";
import {authorizeTemporalIngestion} from "./temporal-ingestion";
import {pdvTemporalSequenceSchema,assessPdvTemporalObservation} from "./temporal-sequence";
import {resolveTemporalZone,sameTemporalZone} from "./temporal-zone";
export async function loadCurrentTemporalCards(input:{organizationId:string;cameraIds:readonly string[];from:string|null;to:string|null}){
 if(process.env.PDV_TEMPORAL_API_ENABLED!=="true"||!input.from||!input.to||!Number.isFinite(Date.parse(input.from))||!Number.isFinite(Date.parse(input.to))||Date.parse(input.from)>=Date.parse(input.to))return [];
 const scope=await getPdvPilotAdminScope();if(!scope||scope.organizationId!==input.organizationId)return [];
 const admin=createAdminClient(),signal=AbortSignal.timeout(8000);
 try{
  const gate=await admin.from("pdv_temporal_gates").select("enabled").eq("organization_id",scope.organizationId).abortSignal(signal).maybeSingle();if(gate.error||gate.data?.enabled!==true)return [];
  let query=admin.from("pdv_temporal_sessions").select("session_id,camera_id,state,sequence,visual,usage_unknown").eq("organization_id",scope.organizationId).gt("expires_at",new Date().toISOString()).gte("sequence->>startedAt",input.from).lt("sequence->>startedAt",input.to).order("created_at",{ascending:false}).limit(5);
  if(input.cameraIds.length)query=query.in("camera_id",[...input.cameraIds]);
  const {data,error}=await query.abortSignal(signal);if(error||!data)return [];
  const cards=[];
  for(const row of data){
   const sequence=pdvTemporalSequenceSchema.safeParse(row.sequence);
   if(!sequence.success||sequence.data.organizationId!==scope.organizationId||sequence.data.cameraId!==row.camera_id||sequence.data.sessionId!==row.session_id||!await authorizeTemporalIngestion(admin,sequence.data))continue;
   if(row.visual&&!sameTemporalZone(row.visual.zoneContext,(await resolveTemporalZone(admin,sequence.data))?.context))continue;
   const observation=row.visual?.analysis?.result;
   const assessment=observation?assessPdvTemporalObservation(sequence.data,observation):null;
   const cost=row.visual?.analysis?.usage?.estimatedCostUsd;
   cards.push({sessionId:row.session_id,terminalId:sequence.data.terminalId,state:String(row.state),diagnosticCount:assessment?.diagnosticCount??null,costUsd:typeof cost==="number"&&Number.isFinite(cost)&&cost>=0?cost:null,
    evidenceIds:row.visual?sequence.data.frames.slice(0,3).map(f=>f.evidenceId):[]});
  }
  return cards;
 }catch{return [];}
}
