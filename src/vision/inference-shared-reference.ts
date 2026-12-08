import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isolatedInferencePreview, HOMOLOG_DATABASE, previewGateway } from "@/src/inference-homolog/preview";
import { executeInferenceLunaHandoff, inferenceLunaKey, packetSchema, type TrustedLunaHandoff, type VerifiedLunaFrame } from "./inference-luna-handoff";
import { dispatchInferenceLuna, makeInferenceLunaLedger } from "./inference-luna-runtime";
import type { hybridPublishSchema } from "./inference-hybrid";
import type { z } from "zod";

type Row={id:string;organization_id:string;camera_id:string;agent_event_id:string;analysis_job_id:string;started_at:string;ended_at:string};
type Manifest={storage_asset_id:string;frame_label:string;captured_at:string;content_sha256:string};
type View=z.infer<typeof hybridPublishSchema>["view"];
export function sharedReferenceCandidate(view:View) {
  return view.status==="observed" && view.evidenceMode==="shared_capture" && ((view.context.observedPeoplePeak??0)>1 || (view.context.observedVehiclesPeak??0)>0 ||
    view.context.facts.some(f=>f.ruleCode==="visual_change" || f.type==="object_moved"));
}
export async function reviewSharedReference(admin:SupabaseClient,digest:string,row:Row,view:View,readManifest:()=>Promise<Manifest[]>) {
  if (!isolatedInferencePreview() || process.env.MONITORIA_INFERENCE_SHARED_REFERENCE_LUNA!=="1" ||
      process.env.MONITORIA_INFERENCE_LUNA_ENABLED!=="1" || !process.env.OPENAI_API_KEY ||
      row.organization_id!==process.env.MONITORIA_INFERENCE_LUNA_ORGANIZATION_ID || !sharedReferenceCandidate(view)) return;
  const authority=async()=>{const {data,error}=await admin.rpc("inference_homolog_reference_authority",{p_digest:digest,p_ingestion:row.id,p_revision:view.eventRevision});return !error&&typeof data==="string"?data:null;};
  const installation=await authority();
  if (!installation) return;
  const manifest=(await readManifest()).filter(f=>["start","peak","end"].includes(f.frame_label)&&Date.parse(f.captured_at)>=Date.parse(row.started_at)&&Date.parse(f.captured_at)<=Date.parse(row.ended_at))
    .sort((a,b)=>Date.parse(a.captured_at)-Date.parse(b.captured_at));
  if(manifest.length<2||manifest.length>3||new Set(manifest.map(f=>f.captured_at)).size!==manifest.length||new Set(manifest.map(f=>f.content_sha256)).size<2)return;
  const trusted:TrustedLunaHandoff={organizationId:row.organization_id,cameraId:row.camera_id,eventId:row.agent_event_id,analysisJobId:row.analysis_job_id,
    installationId:installation,hostId:installation,vmId:null,source:"live_agent",mediaConsent:true,publishedRevision:view.eventRevision,referenceOnly:true,
    stillAuthorized:async()=>await authority()===installation};
  const anchors=manifest.map(f=>({requestId:"reference-"+row.id,frameId:f.storage_asset_id}));
  const packet=packetSchema.parse({schemaVersion:"monitoria-luna-review/1",organizationId:row.organization_id,cameraId:row.camera_id,eventId:row.agent_event_id,eventRevision:view.eventRevision,
    idempotencyKey:inferenceLunaKey(trusted),reason:"category_unqualified",evidenceAnchors:anchors,
    context:{...view.context,firstAt:row.started_at,lastAt:row.ended_at}});
  const old=makeInferenceLunaLedger(admin);
  await executeInferenceLunaHandoff(packet,trusted,{
    resolve:async refs=>{
      const result:VerifiedLunaFrame[]=[];
      for(const ref of refs){
        const f=manifest.find(item=>item.storage_asset_id===ref.frameId);
        if(!f)return [];
        const response=await previewGateway(HOMOLOG_DATABASE+"/pilot-reference-media",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({p_digest:digest,p_ingestion:row.id,p_revision:view.eventRevision,p_asset:f.storage_asset_id})});
        if(!response.ok||!response.headers.get("content-type")?.startsWith("image/jpeg"))return [];
        const expiresAt=response.headers.get("x-reference-expires-at");
        if(!expiresAt||Date.parse(expiresAt)<=Date.now())return [];
        const jpeg=new Uint8Array(await response.arrayBuffer());
        if(jpeg.length>1_000_000||createHash("sha256").update(jpeg).digest("hex")!==f.content_sha256)return [];
        result.push({...ref,organizationId:row.organization_id,cameraId:row.camera_id,eventId:row.agent_event_id,analysisJobId:row.analysis_job_id,capturedAt:f.captured_at,expiresAt,sha256:f.content_sha256,jpeg});
      }
      return result;
    },
    ledger:{reserve:async input=>{const {data,error}=await admin.rpc("inference_homolog_reference_reserve",{p_digest:digest,p_ingestion:row.id,p_revision:view.eventRevision,p_key:input.key});if(error)throw Error("reference_reservation");return typeof data==="string"?{state:"reserved" as const,attemptId:data}:{state:"duplicate" as const};},finish:old.finish},
    dispatch:dispatchInferenceLuna,
  });
}
