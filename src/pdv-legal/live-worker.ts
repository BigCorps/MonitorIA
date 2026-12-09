import { createAdminClient } from "@/src/lib/supabase/admin";
import { getAuthorizedPdvBranches } from "./authorized-terminals";
import { decryptPdvCredentials,getOfficialPdvCredentials } from "./credentials";
import { pdvMayStartWithCamera, uniquePdvTerminalCameraKeys } from "./monitoring-visibility";
import { nextLivePdvWindow } from "./live-window";
import { makePdvInternalQueue,makePdvGlobalReadBudget,type PdvInternalRpc } from "./supabase-rpc-adapter";
import { executeTabletCloudSyncBatch } from "./live-sync";

export type PdvCycleResult=Readonly<{
  status:"off"|"idle"|"committed"|"retry_queued"|"manual_review"|"lease_lost";
  salesStored:number;
}>;
const off=():PdvCycleResult=>({status:"off",salesStored:0});
const idle=():PdvCycleResult=>({status:"idle",salesStored:0});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Chamado exclusivamente pela rota protegida. Em ambiente não autorizado,
 * sai SEM acessar banco ou PDV. Não guarda secrets no Agent nem no browser.
 */
export async function runPdvMonitoringCycle():Promise<PdvCycleResult>{
  const env=process.env;
  const org=env.PDV_LEGAL_PILOT_ORGANIZATION_ID??"";
  const branch=env.PDV_LEGAL_PILOT_BRANCH_CODE??"";
  const tz=env.PDV_LEGAL_VERIFIED_TIME_ZONE??"";
  // Fiscal-only collection is explicitly scoped to the same authorized pilot.
  // It never certifies provider clock precision or enables visual reconciliation.
  const fiscalOnly=env.PDV_LEGAL_FISCAL_ONLY_ENABLED==="true";
  const clockCalibrated=env.PDV_LEGAL_CLOCK_CALIBRATED==="true";
  if(env.PDV_LEGAL_CRON_ENABLED!=="true" ||
     env.PDV_LEGAL_SYNC_ENABLED!=="true" ||
     env.PDV_LEGAL_MONITORING_ENABLED!=="true" ||
     (!clockCalibrated&&!fiscalOnly) ||
     env.PDV_LEGAL_PILOT_CONFIG_ENABLED!=="true" ||
     env.PDV_LEGAL_API_PROVIDER!=="tabletcloud" ||
     env.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED!=="true" ||
     env.PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED!=="true" ||
     !uuid.test(org)||!/^[1-9]\d{0,9}$/.test(branch)||
     !tz||!env.PDV_LEGAL_CREDENTIALS_KEY_B64||
     !env.PDV_LEGAL_INTEGRATION_USERNAME||!env.PDV_LEGAL_INTEGRATION_PASSWORD)
    return off();

  const authorized=getAuthorizedPdvBranches(env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,org)
    .find(row=>row.code===branch);
  if(!authorized)return off();
  const admin=createAdminClient();
  const connection=await admin.from("pdv_legal_connections")
    .select("status,credential_ciphertext,updated_at").eq("organization_id",org).maybeSingle();
  if(connection.error||connection.data?.status!=="paused"||!connection.data.credential_ciphertext)
    return off();
  let secure,officialCredentials;
  try {
    secure=decryptPdvCredentials(org,connection.data.credential_ciphertext,
      env.PDV_LEGAL_CREDENTIALS_KEY_B64);
    officialCredentials=getOfficialPdvCredentials(secure,branch);
  }catch{return {status:"manual_review",salesStored:0};}
  const credentialUpdatedAt=Date.parse(String(connection.data.updated_at));
  const bindings=await admin.from("pdv_legal_camera_bindings")
    .select("camera_id,branch_code,terminal_id,status,zone_id").eq("organization_id",org)
    .eq("branch_code",branch).eq("status","draft").limit(30);
  if(bindings.error||!bindings.data?.length)return idle();
  const unique=uniquePdvTerminalCameraKeys(bindings.data.map(row=>({
    cameraId:String(row.camera_id),branchCode:String(row.branch_code),
    terminalId:String(row.terminal_id).toUpperCase(),zoneId:String(row.zone_id),
  }))).filter(row=>authorized.terminalIds.includes(row.terminalId));
  if(!unique.length)return idle();
  // Perfil e zona devem continuar válidos mesmo após mudança do perfil.
  const zones=await admin.from("camera_zones").select("id,camera_profile_id")
    .eq("organization_id",org).eq("zone_type","service")
    .in("id",unique.map(b=>b.zoneId));
  if(zones.error||!zones.data?.length)return idle();
  const profiles=await admin.from("camera_profiles").select("id,camera_id")
    .eq("organization_id",org).eq("is_active",true)
    .in("id",zones.data.map(z=>String(z.camera_profile_id)));
  if(profiles.error||!profiles.data)return idle();
  const linkedZoneCameras=new Set(profiles.data.flatMap(profile=>
    zones.data!.filter(zone=>String(zone.camera_profile_id)===String(profile.id))
      .map(zone=>String(profile.camera_id)+":"+String(zone.id))));
  const validUnique=unique.filter(b=>linkedZoneCameras.has(b.cameraId+":"+b.zoneId));
  if(!validUnique.length)return idle();

  const [cams,rights]=await Promise.all([
    admin.from("cameras")
      .select("id,status,pairing_status,last_seen_at")
      .eq("organization_id",org).in("id",validUnique.map(x=>x.cameraId)),
    admin.from("camera_entitlements")
      .select("camera_id,monitoring_allowed,capture_ends_at")
      .eq("organization_id",org).in("camera_id",validUnique.map(x=>x.cameraId)),
  ]);
  if(cams.error||rights.error||!cams.data||!rights.data)return idle();
  const now=new Date();
  const byCamera=new Map(cams.data.map(row=>[String(row.id),row]));
  const byRight=new Map(rights.data.map(row=>[String(row.camera_id),row]));
  const terminals=validUnique.filter(binding=>{
    const c=byCamera.get(binding.cameraId),right=byRight.get(binding.cameraId);
    if(!c||!right||c.pairing_status!=="paired"||
       right.monitoring_allowed!==true)return false;
    if(right.capture_ends_at&&Date.parse(String(right.capture_ends_at))<=now.getTime())
      return false;
    // The fiscal record may arrive after the RTMP window closes. Do not lose
    // an authorized sale solely because the camera is briefly offline.
    if(fiscalOnly)return true;
    return pdvMayStartWithCamera("connected",{
      pairingStatus:String(c.pairing_status??""),
      cameraStatus:String(c.status??""),
      monitoringAllowed:right.monitoring_allowed===true,
      lastSeenAt:c.last_seen_at?String(c.last_seen_at):null,
      nowIso:now.toISOString(),
    });
  }).map(x=>x.terminalId);
  if(!terminals.length)return idle();

  const rpc:PdvInternalRpc=async(operation,args)=>{
    const result=await admin.rpc(operation,args as Record<string,unknown>);
    return{data:result.data,error:result.error};
  };
  // Fiscal-only RPC checks organization, live entitlement, current SERVICE zone,
  // terminal uniqueness and read budget without depending on camera frame timing.
  // The checkpoint advances only after the atomic commit of a completed batch.
  const activation=await admin.rpc(fiscalOnly?"pdv_legal_begin_fiscal_sync":"pdv_legal_begin_live_sync",{
    p_organization_id:org,p_branch_code:branch,
  });
  if(activation.error||typeof activation.data!=="string")return off();
  const checkpoint=await admin.from("pdv_legal_sync_checkpoints")
    .select("status,last_successful_at,activation_started_at,last_recent_successful_at")
    .eq("organization_id",org).eq("branch_code",branch).maybeSingle();
  if(checkpoint.error||checkpoint.data?.status!=="enabled")return off();

  const lastSuccess=checkpoint.data.last_successful_at
    ? Date.parse(String(checkpoint.data.last_successful_at)):Date.parse(String(activation.data));
  const recentAt=checkpoint.data.last_recent_successful_at
    ? Date.parse(String(checkpoint.data.last_recent_successful_at)):NaN;
  const recentHealthy=Number.isFinite(recentAt)&&now.getTime()-recentAt<=4*60_000;
  // Prioritize current receipts whenever contiguous fiscal recovery lags.
  // One in three scheduler minutes is available to history after recent success.
  // Operational recovery: the authorized Ideal Life official-API pilot must
  // spend every available lagged cycle on fresh receipts while video exists.
  // Keep the historical cursor and failed batches intact for later recovery.
  const prioritizeLiveReceipts=!!officialCredentials &&
    org==="551ce365-83ed-40b4-9b28-574e0adb228f" && branch==="37766";
  const useRecent=Number.isFinite(lastSuccess)&&now.getTime()-lastSuccess>10*60_000 &&
    (prioritizeLiveReceipts || !recentHealthy || now.getUTCMinutes()%3!==0);
  if(!useRecent){
    // Não adicionar uma janela por cron enquanto já há trabalho fiscal pendente:
    // isso criava uma fila de janelas sobrepostas que envelhecia na mesma
    // velocidade do relógio, atrasando a venda além dos 35 min de vídeo local.
    // A RPC continua escolhendo o lote mais antigo; nunca pulamos uma lacuna.
    const outstanding=await admin.from("pdv_legal_sync_batches")
      .select("id").eq("organization_id",org).eq("branch_code",branch).eq("sync_lane","history")
      .neq("state","committed").limit(1);
    if(outstanding.error)return {status:"manual_review",salesStored:0};
    // Recover a transient validation/transport failure without skipping the
    // original fiscal window. At most two automatic replays (three total claims).
    // A genuinely invalid payload remains fail-closed for manual investigation.
    const blocked=await admin.from("pdv_legal_sync_batches")
      .select("id,attempt_count,failure_code,retry_after")
      .eq("organization_id",org).eq("branch_code",branch)
      .eq("sync_lane","history").eq("state","exhausted").order("window_from",{ascending:true}).limit(1);
    if(blocked.error)return {status:"manual_review",salesStored:0};
    if(blocked.data?.length){
      const batch=blocked.data[0];
      const retryable=batch.failure_code==="invalid_payload" &&
        Number(batch.attempt_count)<3 &&
        !!batch.retry_after && Date.parse(String(batch.retry_after))<=now.getTime();
      const transientRetry=(batch.failure_code==="provider_unavailable"||batch.failure_code==="rate_limited") &&
        !!batch.retry_after && Date.parse(String(batch.retry_after))+15*60_000<=now.getTime() &&
        recentHealthy;
      // Release the pre-rotation historical auth failure only after the new
      // credential has proved itself in a recent committed window. Never jump
      // the historical cursor or repeatedly release a fresh auth failure.
      const authRetry=!!officialCredentials && batch.failure_code==="token_expired" &&
        Number(batch.attempt_count)<4 && recentHealthy &&
        Number.isFinite(credentialUpdatedAt) && recentAt>=credentialUpdatedAt &&
        !!batch.retry_after && Date.parse(String(batch.retry_after))<credentialUpdatedAt;
      if(!retryable&&!transientRetry&&!authRetry){
        console.error("pdv_sync_requires_review",{
          organizationId:org,branchId:branch,batchId:batch.id,
          reason:batch.failure_code??"unknown",
        });
        return {status:"manual_review",salesStored:0};
      }
      // Optimistic conditions ensure a second cron cannot reset an active lease.
      const reset=transientRetry?await admin.from("pdv_legal_sync_batches")
        .update({state:"prepared",attempt_count:0,failure_code:null,retry_after:now.toISOString()})
        .eq("id",batch.id).eq("organization_id",org).eq("branch_code",branch)
        .eq("sync_lane","history").eq("state","exhausted").eq("attempt_count",batch.attempt_count)
        .eq("failure_code",batch.failure_code).lte("retry_after",new Date(now.getTime()-15*60_000).toISOString())
        .select("id"):
        await admin.from("pdv_legal_sync_batches")
        .update({state:"prepared",failure_code:null,retry_after:now.toISOString()})
        .eq("id",batch.id).eq("organization_id",org).eq("branch_code",branch)
        .eq("state","exhausted").eq("attempt_count",batch.attempt_count)
        .eq("failure_code",authRetry?"token_expired":"invalid_payload").lte("retry_after",now.toISOString())
        .select("id");
      if(reset.error){
        console.error("pdv_sync_retry_reset_failed",{
          organizationId:org,branchId:branch,batchId:batch.id,
          code:typeof reset.error.code==="string" && /^[A-Z0-9]{5}$/.test(reset.error.code) ? reset.error.code : "unknown",
        });
        return {status:"manual_review",salesStored:0};
      }
      if(!reset.data?.length)return idle();
      console.warn("pdv_sync_retry_released",{
        organizationId:org,branchId:branch,batchId:batch.id,
        previousAttempts:batch.attempt_count,
      });
    }
  
    if(Number.isFinite(lastSuccess) && now.getTime()-lastSuccess>30*60_000){
      console.warn("pdv_sync_checkpoint_lag",{
        organizationId:org,branchId:branch,
        lagMinutes:Math.floor((now.getTime()-lastSuccess)/60_000),
      });
    }
    if(!outstanding.data?.length){
      const window=nextLivePdvWindow({
        activatedAt:String(activation.data),
        lastSuccessfulAt:checkpoint.data.last_successful_at
          ? String(checkpoint.data.last_successful_at):null,
        now:now.toISOString(),
      });
      if(window){
        const scheduled=await admin.from("pdv_legal_sync_batches").upsert({
          organization_id:org,branch_code:branch,
          window_from:window.from,window_to:window.to,state:"prepared",sync_lane:"history",
        },{onConflict:"organization_id,branch_code,window_from,window_to",ignoreDuplicates:true});
        if(scheduled.error)return {status:"manual_review",salesStored:0};
      }
    }
  
  
  }

  const globalBudget=makePdvGlobalReadBudget(rpc,org);
  const reserve=async()=>{
    // Uma só vaga por HTTP; se outra câmera acabou de consumir a vaga,
    // aguarda brevemente em vez de marcar venda como falha.
    for(let attempt=0;attempt<4;attempt++){
      try{await globalBudget();return;}catch(error){
        if(!(error instanceof Error)||error.message!=="pdv_rate_limited"||attempt===3)
          throw error;
        await new Promise(resolve=>setTimeout(resolve,1100));
      }
    }
  };
  return executeTabletCloudSyncBatch({
    organizationId:org,authorizedOrganizationId:org,branchId:branch,terminalIds:terminals,
    credentials:{
      code:secure.code,apiToken:secure.apiToken,
      integrationUsername:env.PDV_LEGAL_INTEGRATION_USERNAME,
      integrationPassword:env.PDV_LEGAL_INTEGRATION_PASSWORD,
    },
    verifiedTimeZone:tz,
    officialCredentials,
    gate:{
      explicitlyEnabled:true,formalAuthorizationVerified:true,
      credentialScopeVerified:true,providerContractVerified:true,
      clockCalibrated,liveCameraLinked:!fiscalOnly,
      fiscalOnlyEnabled:fiscalOnly,
    },
    queue:makePdvInternalQueue(rpc,useRecent?"recent":"history"),reserveGlobalSlot:reserve,
  });
}
