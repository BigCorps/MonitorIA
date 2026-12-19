import type {SupabaseClient} from "@supabase/supabase-js";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {validAndroidAuthorization} from "@/src/lib/android-agent-policy";
import {completeRecoveredPdvEvidence,type ReadyRecoveryRow} from "./recovered-sale-evidence";
import {recoverPdvUploadedClip,type UploadedClipRow} from "./uploaded-clip-recovery";
import {loadIntegrationAssignmentGroups} from "./integration-assignment";
import {buildPdvSaleClipRows,PDV_SALE_CLIP_SOURCE_WINDOW_MS,type PdvClipBinding} from "./sale-clip-plan";

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
type Candidate={id:string;site_id:string;status:string;platform:string;android_private:boolean|null;android_conventional:boolean|null};

/** No request is created when the integration/camera authorization is absent
 * or when multiple enabled Agents own the camera. Offline is not disabled.
 * The Agent claim endpoint continues to enforce its own authorization. */
export async function reconcilePdvSaleClipRequests(db?:SupabaseClient,env=process.env,now=Date.now()){
 const org=env.PDV_LEGAL_PILOT_ORGANIZATION_ID??"";
 if(env.PDV_SALE_CLIP_RECONCILE_ENABLED!=="true"||
    env.PDV_SALE_CLIPS_ENABLED!=="true"||env.PDV_TEMPORAL_API_ENABLED!=="true"||
    env.PDV_LEGAL_CRON_ENABLED!=="true"||!uuid.test(org))
   return {status:"off",planned:0,inserted:0};
 const admin=db??createAdminClient();
 const unavailable={status:"unavailable",planned:0,inserted:0};
 try{
  const cameras=await admin.from("cameras").select("id,site_id")
    .eq("organization_id",org).eq("pairing_status","paired").limit(33);
  if(cameras.error||!cameras.data||cameras.data.length>32)return unavailable;
  if(!cameras.data.length)return {status:"idle",planned:0,inserted:0};
  const groups=await loadIntegrationAssignmentGroups(admin,org,cameras.data.map(c=>String(c.id)),{env,nowMs:now});
  const ids=Object.keys(groups);
  if(!ids.length)return {status:"idle",planned:0,inserted:0};
  const [links,agents]=await Promise.all([
    admin.from("agent_cameras").select("camera_id,agent_id").in("camera_id",ids).eq("enabled",true).limit(129),
    admin.from("agents").select("id,site_id,status,platform,android_private,android_conventional")
      .eq("organization_id",org).neq("status","disabled").limit(129),
  ]);
  if(links.error||agents.error||!links.data||!agents.data||links.data.length>128||agents.data.length>128)return unavailable;
  const candidates=new Map<string,Candidate>(agents.data.map(a=>[String(a.id),a as Candidate]));
  const bindings:PdvClipBinding[]=[];
  for(const id of ids){
   const camera=cameras.data.find(c=>c.id===id);
   const owners=[...new Set(links.data.filter(l=>l.camera_id===id).map(l=>String(l.agent_id)))]
     .map(a=>candidates.get(a)).filter((a):a is Candidate=>!!a&&a.site_id===camera?.site_id);
   if(owners.length!==1)continue;
   const owner=owners[0]!;
   if(owner.android_conventional===true)continue;
   if(owner.android_private===true || owner.platform==="android"){
    if(owner.android_private!==true||env.MONITORIA_ANDROID_PRIVATE_AGENT_ENABLED!=="true")continue;
    const [key,policy]=await Promise.all([
      admin.from("agent_installation_keys").select("android_authorization_id,installation_platform").eq("agent_id",owner.id).maybeSingle(),
      admin.from("android_agent_project_authorizations").select("id,camera_ids,expires_at,enabled,maximum_cameras,second_camera_validated_at")
        .eq("organization_id",org).eq("site_id",owner.site_id).eq("enabled",true).gt("expires_at",new Date(now).toISOString()).limit(33)
    ]);
    if(key.error||policy.error||key.data?.installation_platform!=="android"||
       !policy.data?.some(p=>p.id===key.data?.android_authorization_id&&validAndroidAuthorization(p,now)&&Array.isArray(p.camera_ids)&&p.camera_ids.includes(id)))continue;
   }
   for(const a of groups[id]??[]){
    if(a.organizationId===org&&a.cameraId===id)
      bindings.push({cameraId:id,zoneId:a.zoneId,branchCode:a.branchId,terminalId:a.terminalId.toUpperCase(),agentId:owner.id});
   }
  }
  if(!bindings.length)return {status:"idle",planned:0,inserted:0};
  // Process only the existing source window: no retroactive reassignment of
  // older receipts to a newly paired camera/Agent.
  const sales=await admin.from("pdv_legal_sale_records")
    .select("branch_code,terminal_id,sale_id,opened_at,received_at,registered_units,cancelled_units").eq("organization_id",org)
    .in("branch_code",[...new Set(bindings.map(b=>b.branchCode))])
    .gte("received_at",new Date(now-PDV_SALE_CLIP_SOURCE_WINDOW_MS).toISOString())
    .lte("received_at",new Date(now-2000).toISOString()).order("received_at",{ascending:false}).limit(150);
  if(sales.error||!sales.data)return unavailable;
  const linuxCandidates=bindings.filter(b=>candidates.get(b.agentId)?.platform==="linux");
  const linuxWorkers=linuxCandidates.length?await admin.from("pdv_local_inference_workers")
   .select("agent_id,camera_id").eq("organization_id",org).eq("enabled",true)
   .in("agent_id",[...new Set(linuxCandidates.map(b=>b.agentId))]):{data:[],error:null};
  const linuxBindings=linuxWorkers.error?[]:linuxCandidates.filter(b=>linuxWorkers.data?.some(w=>w.agent_id===b.agentId&&w.camera_id===b.cameraId));
  const rows=buildPdvSaleClipRows(org,sales.data,bindings.map(b=>({...b,cloudMinuteWindow:linuxBindings.some(l=>l.agentId===b.agentId&&l.cameraId===b.cameraId)})),now);
  let inserted=0;
  if(rows.length){
   const result=await admin.from("pdv_sale_clips").upsert(rows,{
    onConflict:"organization_id,branch_code,terminal_id,sale_id,part_index,local_module_id",ignoreDuplicates:true,
   }).select("id");
   if(result.error)return unavailable;
   inserted=result.data?.length??0;
  }
  // When an offline Agent never polls again, show an explicit missing-source
  // state rather than leaving requests silently pending indefinitely.
  const nowIso=new Date(now).toISOString(),cutoff=new Date(now-PDV_SALE_CLIP_SOURCE_WINDOW_MS).toISOString();
  for(const binding of bindings){
   const expired=()=>admin.from("pdv_sale_clips").update({
    status:"unavailable",claim_token:null,lease_expires_at:null,
    error_code:"source_expired_before_capture",updated_at:nowIso,
   }).eq("organization_id",org).eq("agent_id",binding.agentId).eq("camera_id",binding.cameraId)
     .eq("zone_id",binding.zoneId).eq("branch_code",binding.branchCode).eq("terminal_id",binding.terminalId).is("local_module_id",null)
     .lt("requested_start_at",cutoff);
   const results=await Promise.all([
    expired().in("status",["pending","retry"]).abortSignal(AbortSignal.timeout(4000)),
    expired().eq("status","claimed").lt("lease_expires_at",nowIso).abortSignal(AbortSignal.timeout(4000)),
   ]);
   if(results.some(result=>result.error))return {status:"unavailable",planned:rows.length,inserted};
  }
  // Recover uploaded MP4s independently from the preview/ACK, even after
  // the local ring expires. Exact current Android authorization was checked
  // above; never touch a live claim or a different camera/terminal binding.
  const androidBindings=bindings.filter(b=>candidates.get(b.agentId)?.android_private===true);
  // Linux is opt-in through the existing authorized local inference worker.
  // It may recover MP4 and thumbnail, but must not submit a paid AI session.
  const recoveryBindings=[...androidBindings,...linuxBindings];
  if(recoveryBindings.length){
   const recent=await admin.from("pdv_sale_clips")
    .select("id,organization_id,agent_id,camera_id,zone_id,branch_code,terminal_id,status,attempts,updated_at,lease_expires_at,requested_start_at,requested_end_at,expires_at")
    .eq("organization_id",org).in("agent_id",[...new Set(recoveryBindings.map(b=>b.agentId))])
    .in("camera_id",[...new Set(recoveryBindings.map(b=>b.cameraId))])
    .is("local_module_id",null).in("status",["retry","unavailable","claimed"]).gte("attempts",1)
    .gte("requested_start_at",new Date(now-24*3600_000).toISOString())
    .gt("expires_at",nowIso)
    .or("status.neq.claimed,lease_expires_at.lte."+nowIso)
    .order("requested_start_at",{ascending:false}).limit(16);
   let recovered=0;
   for(const row of recent.error?[]:recent.data??[]){
    if(recovered>=2)break;
    if(!recoveryBindings.some(b=>b.agentId===row.agent_id&&b.cameraId===row.camera_id&&b.zoneId===row.zone_id&&b.branchCode===row.branch_code&&b.terminalId===String(row.terminal_id).toUpperCase()))continue;
    if(await recoverPdvUploadedClip(admin,row as UploadedClipRow))recovered++;
   }
  }
  if(androidBindings.length){
   // Recover missing evidence even when the MP4 was previously marked ready.
   // Keep work bounded: one decode per minute, independent of device capture.
   const ready=await admin.from("pdv_sale_clips")
    .select("id,organization_id,agent_id,camera_id,zone_id,branch_code,terminal_id,status,attempts,updated_at,lease_expires_at,requested_start_at,requested_end_at,expires_at,content_sha256,byte_size,preview_sha256,visual_submitted,next_attempt_at")
     .eq("organization_id",org).eq("status","ready").is("local_module_id",null)
    .in("agent_id",[...new Set(androidBindings.map(b=>b.agentId))]).in("camera_id",[...new Set(androidBindings.map(b=>b.cameraId))])
    .gte("requested_start_at",new Date(now-24*3600_000).toISOString()).gt("expires_at",nowIso).lte("next_attempt_at",new Date().toISOString())
    .or("preview_sha256.is.null,visual_submitted.eq.false")
    .order("requested_start_at",{ascending:false}).limit(12);
   for(const row of ready.error?[]:ready.data??[]){
    if(!androidBindings.some(b=>b.agentId===row.agent_id&&b.cameraId===row.camera_id&&b.zoneId===row.zone_id&&b.branchCode===row.branch_code&&b.terminalId===String(row.terminal_id).toUpperCase()))continue;
    await completeRecoveredPdvEvidence(admin,row as ReadyRecoveryRow);
    break;
   }
  }
  if(linuxBindings.length){
   const ready=await admin.from("pdv_sale_clips")
    .select("id,organization_id,agent_id,camera_id,zone_id,branch_code,terminal_id,status,attempts,updated_at,lease_expires_at,requested_start_at,requested_end_at,expires_at,content_sha256,byte_size,preview_sha256,visual_submitted,next_attempt_at")
    .eq("organization_id",org).eq("status","ready").is("local_module_id",null).is("preview_sha256",null)
    .in("agent_id",[...new Set(linuxBindings.map(b=>b.agentId))]).in("camera_id",[...new Set(linuxBindings.map(b=>b.cameraId))])
    .gte("requested_start_at",new Date(now-24*3600_000).toISOString()).gt("expires_at",nowIso).lte("next_attempt_at",new Date().toISOString())
    .order("requested_start_at",{ascending:false}).limit(12);
   for(const row of ready.error?[]:ready.data??[]){
    if(!linuxBindings.some(b=>b.agentId===row.agent_id&&b.cameraId===row.camera_id&&b.zoneId===row.zone_id&&b.branchCode===row.branch_code&&b.terminalId===String(row.terminal_id).toUpperCase()))continue;
    await completeRecoveredPdvEvidence(admin,row as ReadyRecoveryRow,{previewOnly:true});
    break;
   }
  }
  return {status:"ok",planned:rows.length,inserted};
 }catch{return unavailable;}
}
