import type {SupabaseClient} from "@supabase/supabase-js";
import {z} from "zod";
import {calibratedFiscalOffsets} from "./fiscal-sampling-hints";
import type {AttendedBounds} from "./attended-context";

const action="pdv_evidence_sampling_plan_v1";
const planSchema=z.object({
 version:z.literal(1),clipHash:z.string().regex(/^[a-f0-9]{64}$/),zoneId:z.string().uuid(),
 start:z.string().datetime({offset:true}),end:z.string().datetime({offset:true}),
 bounds:z.object({left:z.number(),top:z.number(),right:z.number(),bottom:z.number()}).strict(),
 mode:z.enum(["paired_motion","calibrated_fiscal"]),offsetsMs:z.array(z.number().int().min(0).max(180000)).max(100),
}).strict();
type Plan=z.infer<typeof planSchema>;
const calibrationSchema=z.object({
 version:z.literal(1),cameraId:z.string().uuid(),moduleId:z.string().uuid(),terminalId:z.string(),
 verifiedAt:z.string().datetime({offset:true}),validFrom:z.string().datetime({offset:true}),validUntil:z.string().datetime({offset:true}),
 offsetMs:z.number().int(),uncertaintyMs:z.number().int(),sampleCount:z.number().int(),
}).strict();
type Scope={id:string;organization_id:string;camera_id:string;zone_id:string;local_module_id:string;sale_id:string;branch_code:string;terminal_id:string;content_sha256:string;requested_start_at:string;requested_end_at:string};
/** The ready-clip caller has already checked the local grant, immutable MP4
 * SHA, and authorized non-overlapping attended bounds. Store only offsets
 * and sampler provenance in the existing append-only operational audit.
 * No receipt names, quantities, payments or extra model requests.
 * A prior reservation without a plan always retains the legacy sampler.
 * Retries use the first frozen plan, even if fiscal details/calibration change.
 * Caller owns the existing ready-row recovery lease; never replace a plan. */
export async function loadFrozenFiscalSamplingPlan(db:SupabaseClient,row:Scope,bounds:AttendedBounds,actualSeconds:number,lockUntil:string):Promise<Plan|null>{
 const start=new Date(row.requested_start_at).toISOString(),end=new Date(row.requested_end_at).toISOString();
 const duration=Date.parse(end)-Date.parse(start);
 const signal=AbortSignal.timeout(5000);
 const read=()=>db.from("audit_logs").select("metadata")
  .eq("organization_id",row.organization_id).eq("action",action).eq("entity_type","pdv_sale_clip").eq("entity_id",row.id)
  .is("actor_user_id",null).gte("created_at",start).order("id",{ascending:true}).limit(1).abortSignal(AbortSignal.timeout(4000)).maybeSingle();
 function validate(raw:unknown):Plan{
  const p=planSchema.parse(raw);
  if(p.clipHash!==row.content_sha256||p.zoneId!==row.zone_id||p.start!==start||p.end!==end||
    (["left","top","right","bottom"] as const).some(k=>p.bounds[k]!==bounds[k])||
    p.offsetsMs.some((t,i)=>t>duration||(i>0&&t<=p.offsetsMs[i-1]!))||
    (p.mode==="paired_motion"?p.offsetsMs.length!==0:p.offsetsMs.length===0))throw Error("pdv_sampling_plan_scope");
  return p;
 }
 const prior=await read();
 if(prior.error)throw Error("pdv_sampling_plan_unavailable");
 if(prior.data)return validate(prior.data.metadata);
 const reservation=await db.from("pdv_temporal_upload_reservations").select("session_id")
  .eq("organization_id",row.organization_id).eq("session_id",row.id).abortSignal(signal).maybeSingle();
 if(reservation.error)throw Error("pdv_sampling_reservation_unavailable");
 if(reservation.data)return null;
 // A verified camera/terminal calibration is mandatory for fiscal timing.
 // The clip remains explicitly unverified in the temporal sequence contract.
 let offsetsMs:number[]=[];
 const settings=await db.from("billing_accounts").select("metadata").eq("organization_id",row.organization_id).abortSignal(AbortSignal.timeout(4000)).maybeSingle();
 if(!settings.error&&Math.abs(actualSeconds*1000-duration)<=1000){
  const configured=z.array(calibrationSchema).max(16).safeParse(settings.data?.metadata?.pdvFiscalTimingCalibrations);
  const candidates=configured.success?configured.data.filter(c=>c.cameraId===row.camera_id&&c.moduleId===row.local_module_id&&c.terminalId===row.terminal_id&&Date.parse(c.validFrom)<=Date.parse(start)&&Date.parse(c.validUntil)>=Date.parse(end)):[];
  if(candidates.length===1){
   const receipt=await db.from("agent_pdv_receipts").select("receipt").eq("module_id",row.local_module_id)
    .eq("sale_id",row.sale_id).eq("terminal_id",row.terminal_id).abortSignal(AbortSignal.timeout(4000)).maybeSingle();
   if(!receipt.error)offsetsMs=calibratedFiscalOffsets({cameraId:row.camera_id,moduleId:row.local_module_id,terminalId:row.terminal_id,branchCode:row.branch_code,saleId:row.sale_id,startedAt:start,endedAt:end},receipt.data?.receipt,candidates[0]);
  }
 }
 const plan=validate({version:1,clipHash:row.content_sha256,zoneId:row.zone_id,start,end,bounds,mode:offsetsMs.length?"calibrated_fiscal":"paired_motion",offsetsMs});
 // Recheck the existing lease and no accepted session before recording a
 // new plan. This is not an authorization for ingestion or paid analysis.
 const lease=await db.from("pdv_sale_clips").select("id").eq("organization_id",row.organization_id)
  .eq("id",row.id).eq("camera_id",row.camera_id).eq("local_module_id",row.local_module_id)
  .eq("status","ready").eq("visual_submitted",false).eq("content_sha256",row.content_sha256)
  .eq("next_attempt_at",lockUntil).gt("expires_at",new Date().toISOString()).abortSignal(AbortSignal.timeout(4000)).maybeSingle();
 if(lease.error||!lease.data||Date.parse(lockUntil)<=Date.now())throw Error("pdv_sampling_lease_lost");
 const write=await db.from("audit_logs").insert({organization_id:row.organization_id,actor_user_id:null,action,entity_type:"pdv_sale_clip",entity_id:row.id,metadata:plan}).abortSignal(AbortSignal.timeout(4000));
 if(write.error)throw Error("pdv_sampling_plan_unavailable");
 const frozen=await read();
 if(frozen.error||!frozen.data)throw Error("pdv_sampling_plan_unavailable");
 return validate(frozen.data.metadata);
}
