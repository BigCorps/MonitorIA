import { createHash } from "node:crypto";
import { createPdvTokenCache } from "./token-lease";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getAuthorizedPdvBranches } from "./authorized-terminals";
import { decryptPdvCredentials,getOfficialPdvCredentials } from "./credentials";
import { pdvMayStartWithCamera, uniquePdvTerminalCameraKeys } from "./monitoring-visibility";
import { nextLivePdvWindow } from "./live-window";
import { makePdvInternalQueue,makePdvGlobalReadBudget,type PdvInternalRpc } from "./supabase-rpc-adapter";
import { executePdvSyncBatch } from "./live-sync";

export type PdvCycleResult=Readonly<{
  status:"off"|"idle"|"committed"|"retry_queued"|"manual_review"|"lease_lost";
  salesStored:number;
}>;
const off=():PdvCycleResult=>({status:"off",salesStored:0});
const idle=():PdvCycleResult=>({status:"idle",salesStored:0});
const officialTokenCaches = new Map<string, { fingerprint: string; bind: ReturnType<typeof createPdvTokenCache> }>();
function bindOfficialToken(org: string, branch: string, token: string) {
  const scope = org + ":" + branch;
  const fingerprint = createHash("sha256").update(token).digest("hex");
  const existing = officialTokenCaches.get(scope);
  if (existing?.fingerprint === fingerprint) return existing.bind;
  if (officialTokenCaches.size >= 32 && !existing) {
    const oldest = officialTokenCaches.keys().next().value;
    if (oldest) officialTokenCaches.delete(oldest);
  }
  const bind = createPdvTokenCache();
  officialTokenCaches.set(scope, { fingerprint, bind });
  return bind;
}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Chamado exclusivamente pela rota protegida. Em ambiente não autorizado,
 * sai SEM acessar banco ou PDV. Não guarda secrets no Agent nem no browser.
 */
type AdditionalOfficialBranch = Readonly<{
  organizationId: string; branchId: string; siteId: string; terminalIds: string[];
  apiToken: string; verifiedTimeZone: string; updatedAt: string;
}>;

/** Database-configured branches share the existing fiscal motor and rate budget.
 * The legacy pilot remains on its unchanged entry point until separately migrated. */
export async function runAdditionalOfficialPdvMonitoringCycle(): Promise<PdvCycleResult> {
  const env = process.env;
  if (env.PDV_LEGAL_CRON_ENABLED !== "true" || env.PDV_LEGAL_SYNC_ENABLED !== "true" ||
      env.PDV_LEGAL_MONITORING_ENABLED !== "true" || !env.PDV_LEGAL_CREDENTIALS_KEY_B64) return off();
  const admin = createAdminClient();
  const cutoff = new Date(Date.now() - 55_000).toISOString();
  const rows = await admin.from("pdv_legal_official_branches")
    .select("organization_id,branch_code,site_id,terminal_ids,verified_time_zone,credential_ciphertext,updated_at")
    .eq("status","enabled").or("last_attempt_at.is.null,last_attempt_at.lt."+cutoff)
    .order("last_attempt_at",{ascending:true,nullsFirst:true}).order("organization_id").order("branch_code").limit(4);
  if (rows.error) return {status:"manual_review",salesStored:0};
  const results = await Promise.all((rows.data ?? []).map(async row => {
    try {
      if (row.organization_id === env.PDV_LEGAL_PILOT_ORGANIZATION_ID &&
          row.branch_code === env.PDV_LEGAL_PILOT_BRANCH_CODE) return off();
      if (!uuid.test(row.organization_id) || !uuid.test(row.site_id) ||
          !/^[1-9]\d{0,9}$/.test(row.branch_code) || !Array.isArray(row.terminal_ids) ||
          !row.terminal_ids.length || row.terminal_ids.length > 20 ||
          row.terminal_ids.some((id: unknown) => typeof id !== "string" || !/^[A-F0-9]{12}$/.test(id)) ||
          new Set(row.terminal_ids).size !== row.terminal_ids.length) return off();
      const claimed = await admin.from("pdv_legal_official_branches")
        .update({last_attempt_at:new Date().toISOString()})
        .eq("organization_id",row.organization_id).eq("branch_code",row.branch_code)
        .eq("status","enabled").eq("updated_at",row.updated_at)
        .or("last_attempt_at.is.null,last_attempt_at.lt."+cutoff).select("branch_code").maybeSingle();
      if (claimed.error || !claimed.data) return idle();
      const credential = decryptPdvCredentials(row.organization_id,row.credential_ciphertext,env.PDV_LEGAL_CREDENTIALS_KEY_B64!);
      if (credential.code !== row.branch_code || credential.clientId !== row.branch_code ||
          typeof credential.apiToken !== "string" || !credential.apiToken.trim() ||
          credential.apiToken.length > 400 || /[\u0000-\u001f]/.test(credential.apiToken)) return off();
      return await runPdvBranchMonitoringCycle({
        organizationId:row.organization_id,branchId:row.branch_code,siteId:row.site_id,
        terminalIds:row.terminal_ids,apiToken:credential.apiToken,
        verifiedTimeZone:row.verified_time_zone,updatedAt:row.updated_at,
      });
    } catch { return {status:"manual_review",salesStored:0} as const; }
  }));
  const salesStored = results.reduce((sum,row)=>sum+row.salesStored,0);
  return {status:results.some(row=>row.status==="manual_review")?"manual_review":
    results.some(row=>row.status==="committed")?"committed":
    results.some(row=>row.status==="retry_queued")?"retry_queued":"idle",salesStored};
}

export async function runPdvMonitoringCycle(): Promise<PdvCycleResult> {
  return runPdvBranchMonitoringCycle();
}

async function runPdvBranchMonitoringCycle(additional?: AdditionalOfficialBranch):Promise<PdvCycleResult>{
  const env=process.env;
  const org=additional?.organizationId ?? env.PDV_LEGAL_PILOT_ORGANIZATION_ID ?? "";
  const branch=additional?.branchId ?? env.PDV_LEGAL_PILOT_BRANCH_CODE ?? "";
  const tz=additional?.verifiedTimeZone ?? env.PDV_LEGAL_VERIFIED_TIME_ZONE ?? "";
  const provider=additional ? "official" : env.PDV_LEGAL_API_PROVIDER;
  // The deployed pilot historically used the tabletcloud flag for both providers.
  // Ideal Life is authorized for the official credential only.
  const officialRequired=provider==="official" ||
    (org==="551ce365-83ed-40b4-9b28-574e0adb228f" && branch==="37766");
  // Fiscal-only collection is explicitly scoped to the same authorized pilot.
  // It never certifies provider clock precision or enables visual reconciliation.
  const fiscalOnly=!!additional || env.PDV_LEGAL_FISCAL_ONLY_ENABLED==="true";
  const clockCalibrated=!additional && env.PDV_LEGAL_CLOCK_CALIBRATED==="true";
  if(env.PDV_LEGAL_CRON_ENABLED!=="true" ||
     env.PDV_LEGAL_SYNC_ENABLED!=="true" ||
     env.PDV_LEGAL_MONITORING_ENABLED!=="true" ||
     (!clockCalibrated&&!fiscalOnly) ||
     (!additional && env.PDV_LEGAL_PILOT_CONFIG_ENABLED!=="true") ||
     (provider!=="tabletcloud" && provider!=="official") ||
     (!additional && (env.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED!=="true" ||
     env.PDV_LEGAL_INTEGRATION_SCOPE_VERIFIED!=="true")) ||
     !uuid.test(org)||!/^[1-9]\d{0,9}$/.test(branch)||
     !tz||!env.PDV_LEGAL_CREDENTIALS_KEY_B64)
    return off();

  const authorized=additional ?? getAuthorizedPdvBranches(env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,org)
    .find(row=>row.code===branch);
  if(!authorized)return off();
  const admin=createAdminClient();
  const connection=await admin.from("pdv_legal_connections")
    .select("status,credential_ciphertext,updated_at").eq("organization_id",org).maybeSingle();
  if(connection.error||connection.data?.status!=="paused"||!connection.data.credential_ciphertext)
    return off();
  let secure,officialCredentials;
  try {
    secure=additional ? {code:branch,clientId:branch,apiToken:additional.apiToken} : decryptPdvCredentials(org,connection.data.credential_ciphertext,
      env.PDV_LEGAL_CREDENTIALS_KEY_B64);
    officialCredentials=additional
      ? {code:branch,apiToken:additional.apiToken,clientId:branch}
      : getOfficialPdvCredentials(secure,branch);
  }catch{return {status:"manual_review",salesStored:0};}
  const {PDV_LEGAL_INTEGRATION_USERNAME:username,PDV_LEGAL_INTEGRATION_PASSWORD:password}=env;
  if(!officialCredentials && (officialRequired || !username || !password))return off();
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
      .select("id,site_id,status,pairing_status,last_seen_at")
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
    if(!c||!right||(additional && c.site_id!==additional.siteId)||c.pairing_status!=="paired"||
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
  // Keep historical recovery opt-in for official branches. The legacy lane
  // remains contiguous and is scheduled only after a healthy recent cycle.
  const historySuspended=!!additional || (!!officialCredentials && env.PDV_LEGAL_OFFICIAL_HISTORY_ENABLED!=="true");
  const historicalLag=Number.isFinite(lastSuccess)&&now.getTime()-lastSuccess>10*60_000;
  const useRecent=historySuspended || (historicalLag && (!recentHealthy || now.getUTCMinutes()%3!==0));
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
      try{
        if(additional){
          const current=await admin.from("pdv_legal_official_branches").select("branch_code")
            .eq("organization_id",org).eq("branch_code",branch).eq("status","enabled")
            .eq("updated_at",additional.updatedAt).maybeSingle();
          if(current.error||!current.data)throw new Error("pdv_lease_lost");
        }
        await globalBudget();return;
      }catch(error){
        if(!(error instanceof Error)||error.message!=="pdv_rate_limited"||attempt===3)
          throw error;
        await new Promise(resolve=>setTimeout(resolve,1100));
      }
    }
  };
  return executePdvSyncBatch({
    organizationId:org,authorizedOrganizationId:org,branchId:branch,terminalIds:terminals,
    credentials:officialCredentials ? undefined : {
      code:secure.code,apiToken:secure.apiToken,integrationUsername:username!,integrationPassword:password!,
    },
    verifiedTimeZone:tz,officialCredentials,recent:useRecent,
    bindOfficialToken:officialCredentials ? bindOfficialToken(org,branch,officialCredentials.apiToken) : undefined,
    readStoredOfficialSales:async (refs)=>{
      const rows=await admin.from("pdv_legal_sale_records").select(
        "terminal_id,sale_id,opened_at,received_at,reversed_at,has_item_cancellation,is_reversed,total_amount,cancelled_amount,synced_at",
      ).eq("organization_id",org).eq("branch_code",branch)
        .in("terminal_id",[...new Set(refs.map(ref=>ref.terminalId))])
        .in("sale_id",[...new Set(refs.map(ref=>ref.vendaId))]);
      if(rows.error||!rows.data)throw new Error("pdv_rpc_unavailable");
      return rows.data;
    },
    gate:{
      explicitlyEnabled:true,formalAuthorizationVerified:true,
      credentialScopeVerified:true,providerContractVerified:true,
      clockCalibrated,liveCameraLinked:!fiscalOnly,
      fiscalOnlyEnabled:fiscalOnly,
    },
    queue:makePdvInternalQueue(rpc,useRecent?"recent":"history"),reserveGlobalSlot:reserve,
  });
}
