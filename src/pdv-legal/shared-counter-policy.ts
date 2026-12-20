import type {SupabaseClient} from "@supabase/supabase-js";
import {z} from "zod";
import type {PdvTemporalSequence} from "./temporal-sequence";
import {isAuthorizedPdvTerminal} from "./authorized-terminals";

const configSchema=z.object({enabled:z.literal(true),effectiveFrom:z.string().datetime({offset:true}),zoneIds:z.array(z.string().uuid()).length(2)}).strict();
const MINUTE=60000,LOOKAHEAD=20*MINUTE,MAX_WAIT=25*MINUTE;
type Receipt={opened_at:string|null;received_at:string|null};
/** A complete 20-minute future fiscal window covers ordinary receipt-led
 * sessions (clip planner's maximum). Unknown or invalid times fail closed.
 * This still cannot prove there was no unpaid/unrecorded customer. */
export function overlapsSharedWindow(rows:readonly Receipt[],start:number,end:number):boolean{
 return rows.some(r=>{
  const a=r.opened_at?Date.parse(r.opened_at):NaN,b=r.received_at?Date.parse(r.received_at):NaN;
  return !Number.isFinite(a)||!Number.isFinite(b)||a>b||b-a>LOOKAHEAD||a<=end+MINUTE&&b>=start-MINUTE;
 });
}
export type SharedDecision={kind:"individual"}|{kind:"defer";until:number}|{kind:"shared";peerZoneId:string};
export async function decideSharedCounter(admin:Pick<SupabaseClient,"from"|"rpc">,s:PdvTemporalSequence,profileId:string,raw:unknown,now=Date.now()):Promise<SharedDecision>{
 const individual={kind:"individual"} as const;
 const config=configSchema.safeParse(raw);
 if(!config.success||new Set(config.data.zoneIds).size!==2||!config.data.zoneIds.includes(s.zoneId)||!s.sessionId||!s.branchId||!s.terminalId)return individual;
 const start=Date.parse(s.startedAt),end=Date.parse(s.endedAt);
 if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end||end-start>180000||start<Date.parse(config.data.effectiveFrom))return individual;
 const signal=AbortSignal.timeout(5000);
 try{
  const [clip,bindings]=await Promise.all([
   admin.from("pdv_sale_clips").select("id,sale_id,zone_id,part_count,estimated_start,requested_start_at,requested_end_at,status").eq("organization_id",s.organizationId).eq("camera_id",s.cameraId).eq("branch_code",s.branchId).eq("terminal_id",s.terminalId).eq("id",s.sessionId).is("local_module_id",null).gt("expires_at",new Date(now).toISOString()).abortSignal(signal).maybeSingle(),
   admin.from("pdv_legal_camera_bindings").select("zone_id,branch_code,terminal_id").eq("organization_id",s.organizationId).eq("camera_id",s.cameraId).eq("status","draft").limit(3).abortSignal(signal)
  ]);
  if(clip.error||bindings.error||!clip.data||clip.data.zone_id!==s.zoneId||clip.data.part_count!==1||clip.data.estimated_start!==false||!["claimed","ready"].includes(clip.data.status)||Date.parse(clip.data.requested_start_at)!==start||Date.parse(clip.data.requested_end_at)!==end||bindings.data?.length!==2)return individual;
  const own=bindings.data.find(b=>b.zone_id===s.zoneId&&b.branch_code===s.branchId&&b.terminal_id===s.terminalId);
  const peer=bindings.data.find(b=>b.zone_id!==s.zoneId&&b.branch_code===s.branchId&&config.data.zoneIds.includes(b.zone_id));
  if(!own||!peer||peer.terminal_id===own.terminal_id||!isAuthorizedPdvTerminal(process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,s.organizationId,s.branchId,peer.terminal_id))return individual;
  const zones=await admin.from("camera_zones").select("id,zone_type").eq("organization_id",s.organizationId).eq("camera_profile_id",profileId).in("id",config.data.zoneIds).abortSignal(signal);
  if(zones.error||zones.data?.length!==2||zones.data.some(z=>z.zone_type!=="service"))return individual;
  const cutoff=end+LOOKAHEAD+MINUTE,from=start-MINUTE;
  // All fiscal records (including cancelled/unpaid), not only completed clips.
  const others=await admin.from("pdv_legal_sale_records").select("opened_at,received_at").eq("organization_id",s.organizationId).eq("branch_code",s.branchId).eq("terminal_id",peer.terminal_id).gte("received_at",new Date(from).toISOString()).lte("received_at",new Date(cutoff).toISOString()).limit(501).abortSignal(signal);
  if(others.error||!others.data||others.data.length>=501||overlapsSharedWindow(others.data,start,end))return individual;
  if(now<cutoff)return {kind:"defer",until:cutoff};
  const coverage=await admin.rpc("daily_report_fiscal_coverage",{p_org:s.organizationId,p_branches:[s.branchId],p_from:new Date(from).toISOString(),p_to:new Date(cutoff).toISOString()}).abortSignal(signal);
  if(coverage.error||coverage.data!==true)return now<end+MAX_WAIT?{kind:"defer",until:Math.min(now+MINUTE,end+MAX_WAIT)}:individual;
  // Records with unknown payment time can be open/cancelled sessions. Do not
  // use their neighboring counter while a potentially concurrent receipt exists.
  const unknown=await admin.from("pdv_legal_sale_records").select("sale_id").eq("organization_id",s.organizationId).eq("branch_code",s.branchId).eq("terminal_id",peer.terminal_id).is("received_at",null).or("opened_at.is.null,opened_at.lte."+new Date(end+MINUTE).toISOString()).limit(1).abortSignal(signal);
  if(unknown.error||!unknown.data||unknown.data.length)return individual;
  return {kind:"shared",peerZoneId:peer.zone_id};
 }catch{return individual;}
}
