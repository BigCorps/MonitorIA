import {atomicCrossZoneRead,restrictCrossZoneReconciliation} from "./cross-zone-continuity";
import {z} from "zod";
import {parseStoredTemporalVisual} from "./temporal-storage";
import type {StoredTemporalVisual} from "./temporal-session-executor";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {getPdvPilotAdminScope} from "./pilot-access";
import {authorizeTemporalIngestion} from "./temporal-ingestion";
import {pdvTemporalSequenceSchema,pdvTemporalObservationSchema,assessPdvTemporalObservation} from "./temporal-sequence";
import {resolveTemporalZone,sameTemporalZone} from "./temporal-zone";
import {temporalReconciliationResultSchema,computeCurrentTemporalReconciliation} from "./temporal-reconciliation";
export async function loadCurrentTemporalCards(input:{organizationId:string;cameraIds:readonly string[];from:string|null;to:string|null}){
 if(process.env.PDV_TEMPORAL_API_ENABLED!=="true"||!input.from||!input.to||!Number.isFinite(Date.parse(input.from))||!Number.isFinite(Date.parse(input.to))||Date.parse(input.from)>=Date.parse(input.to))return [];
 const scope=await getPdvPilotAdminScope();if(!scope||scope.organizationId!==input.organizationId)return [];
 const admin=createAdminClient(),signal=AbortSignal.timeout(8000);
 try{
  const gate=await admin.from("pdv_temporal_gates").select("enabled").eq("organization_id",scope.organizationId).abortSignal(signal).maybeSingle();if(gate.error||gate.data?.enabled!==true)return [];
  // The collection pilot only requires the temporal storage migration. Do not
  // query optional reconciliation columns before that separate stage is enabled.
  const reconciliationEnabled=process.env.PDV_TEMPORAL_RECONCILIATION_ENABLED==="true";
  const fields="session_id,camera_id,state,sequence,visual,usage_unknown"+(reconciliationEnabled?",reconciliation,reconciliation_digest":"");
  let query=admin.from("pdv_temporal_sessions").select(fields).eq("organization_id",scope.organizationId).gt("expires_at",new Date().toISOString()).gte("sequence->>startedAt",input.from).lt("sequence->>startedAt",input.to).order("created_at",{ascending:false}).limit(5);
  if(input.cameraIds.length)query=query.in("camera_id",[...input.cameraIds]);
  const {data,error}=await query.abortSignal(signal);if(error||!data)return [];
  const rows=z.array(z.object({session_id:z.string().uuid(),camera_id:z.string().uuid(),state:z.string(),sequence:z.unknown(),visual:z.unknown(),reconciliation:z.unknown().optional(),reconciliation_digest:z.string().nullable().optional()}).passthrough()).safeParse(data);
  if(!rows.success)return [];
  const cards=[];
  for(const row of rows.data){
   let visual:StoredTemporalVisual|null=null;
   if(row.visual){try{visual=parseStoredTemporalVisual(row.visual);}catch{continue;}}
   const sequence=pdvTemporalSequenceSchema.safeParse(row.sequence);
   if(!sequence.success||sequence.data.organizationId!==scope.organizationId||sequence.data.cameraId!==row.camera_id||sequence.data.sessionId!==row.session_id||!await authorizeTemporalIngestion(admin,sequence.data))continue;
   if(visual&&!sameTemporalZone(visual.zoneContext,(await resolveTemporalZone(admin,sequence.data))?.context))continue;
   const parsedObservation=pdvTemporalObservationSchema.safeParse(visual?.analysis?.result);
   const observation=parsedObservation.success?parsedObservation.data:null;
   const assessment=observation?assessPdvTemporalObservation(sequence.data,observation):null;
   const cost=visual?.analysis?.usage?.estimatedCostUsd;
   const parsedReconciliation=temporalReconciliationResultSchema.safeParse(row.reconciliation);
   let reconciliation=parsedReconciliation.success&&parsedReconciliation.data.sessionId===row.session_id&&parsedReconciliation.data.visualDigest===visual?.digest?parsedReconciliation.data:null;
   if(reconciliation){
    const fresh=await admin.rpc("pdv_temporal_load_reconciliation_v2",{p_org:scope.organizationId,p_session:row.session_id}).abortSignal(signal);
    if(fresh.error||fresh.data?.fingerprint!==row.reconciliation_digest)reconciliation=null;
    else reconciliation=restrictCrossZoneReconciliation(computeCurrentTemporalReconciliation(fresh.data.context),{sequence:sequence.data,frames:fresh.data.context.frames,timing:fresh.data.context.timing,zone:fresh.data.context.zone},atomicCrossZoneRead(fresh.data.context.crossZone,sequence.data));
   }
   cards.push({sessionId:row.session_id,terminalId:sequence.data.terminalId,state:String(row.state),diagnosticCount:reconciliation?.registeredUnits!==null&&reconciliation?.registeredUnits!==undefined?reconciliation.observedUnits:null,costUsd:typeof cost==="number"&&Number.isFinite(cost)&&cost>=0?cost:null,
    reconciliation,partialTrackCount:assessment?.reason!=="invalid_observation"&&observation?observation.tracks.length:null,citedMovementCount:assessment?.reason!=="invalid_observation"&&assessment?assessment.samples.length:null,
    tracks:assessment?.reason!=="invalid_observation"&&observation?observation.tracks.slice(0,8).map((t:typeof observation.tracks[number])=>({probableClass:t.probableClass,movements:t.movements.slice(0,6).map((m:typeof t.movements[number])=>({movement:m.movement,evidenceIds:m.evidenceIds.slice(0,8)}))})):[],
    evidenceIds:visual?sequence.data.frames.slice(0,3).map(f=>f.evidenceId):[]});
  }
  return cards;
 }catch{return [];}
}
