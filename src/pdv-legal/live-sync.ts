import { createTabletCloudSource } from "./tabletcloud-source";
import type { TabletCloudCredentials } from "./tabletcloud-api";
import { createOfficialPdvSource } from "./official-source";
import type { OfficialPdvCredentials } from "./credentials";
import { prepareOfficialPdvBatch, type ReadStoredOfficialSales } from "./official-batch";
import type { PdvTokenLease, TokenSource } from "./token-lease";
import { preparePdvLegalBatch } from "./sync-batch";
import { preparePdvAuditStorageRows } from "./storage-rows";
import type { PdvBatchQueue, PdvSyncIteration } from "./sync-iteration";

/**
 * Executa NO MÁXIMO um lote preparado em banco. Não há cron, rota nem import
 * de service_role neste módulo; as dependências são injetadas pelo servidor.
 * Há uma reserva global por chamada HTTP real, inclusive OAuth e retry 401.
 * Cada chamada renova o lease antes de consumir orçamento ou acessar o PDV.
 * O modo fiscalOnlyEnabled persiste cupons sem afirmar relógio calibrado, cobertura
 * visual ou correspondência de itens. A conciliação permanece fail-closed.
 */
export async function executePdvSyncBatch(input:Readonly<{
  organizationId:string;
  authorizedOrganizationId:string|null;
  branchId:string;
  terminalIds:readonly string[];
  credentials?:TabletCloudCredentials;
  officialCredentials?:OfficialPdvCredentials|null;
  verifiedTimeZone:string;
  recent?:boolean;
  readStoredOfficialSales?:ReadStoredOfficialSales;
  bindOfficialToken?:(grant:TokenSource)=>PdvTokenLease;
  gate:Readonly<{
    explicitlyEnabled:boolean;
    formalAuthorizationVerified:boolean;
    credentialScopeVerified:boolean;
    providerContractVerified:boolean;
    clockCalibrated:boolean;
    liveCameraLinked:boolean;
    /** Explicitly authorized fiscal-only collection: timestamps stay UNVERIFIED for vision. */
    fiscalOnlyEnabled?:boolean;
  }>;
  queue:PdvBatchQueue;
  reserveGlobalSlot():Promise<void>;
  request?:typeof fetch;
}>):Promise<PdvSyncIteration>{
  const g=input.gate;
  if(!g.explicitlyEnabled||!g.formalAuthorizationVerified||
     !g.credentialScopeVerified||!g.providerContractVerified||
     (!g.clockCalibrated&&!g.fiscalOnlyEnabled)||
     (!g.liveCameraLinked&&!g.fiscalOnlyEnabled)||
     !input.organizationId||input.organizationId!==input.authorizedOrganizationId||
     !/^[1-9]\d{0,9}$/.test(input.branchId)||
     !input.terminalIds.length||input.terminalIds.some(t=>!/^[A-F0-9]{12}$/.test(t))||
     !input.verifiedTimeZone || (!input.officialCredentials && !input.credentials) ||
     (input.officialCredentials!=null && input.officialCredentials.code!==input.branchId))
    return {status:"off",salesStored:0};

  const lease=await input.queue.claim(input.organizationId,input.branchId);
  if(!lease)return {status:"idle",salesStored:0};
  if(lease.organizationId!==input.organizationId||lease.branchId!==input.branchId)
    return {status:"manual_review",salesStored:0};

  const activeLease=lease;
  let leaseLost=false;
  let stage:"provider_read"|"storage_mapping"|"commit"="provider_read";
  let tabletcloudSource: ReturnType<typeof createTabletCloudSource> | undefined;
  async function requireLease(){
    if(!(await input.queue.renew(activeLease))){
      leaseLost=true;
      throw new Error("pdv_lease_lost");
    }
  }
  try{
    const common={
      organizationId:input.organizationId,
      authorizedOrganizationId:input.organizationId,
      branchId:input.branchId,
      terminalIds:input.terminalIds,
      supplierScopeVerified:true,
      verifiedTimeZone:input.verifiedTimeZone,
      beforeRequest:requireLease,
      reserveRequestSlot:input.reserveGlobalSlot,
      request:input.request,
    };
    let storage;
    let metrics: Awaited<ReturnType<typeof prepareOfficialPdvBatch>>["metrics"] | undefined;
    if(input.officialCredentials){
      const source=createOfficialPdvSource({...common,credentials:input.officialCredentials,
        bindToken:input.bindOfficialToken});
      const prepared=await prepareOfficialPdvBatch({
        organizationId:input.organizationId,verifiedTimeZone:input.verifiedTimeZone,
        window:lease.window,recent:input.recent??true,source,readStoredSales:input.readStoredOfficialSales,
      });
      storage=prepared.storage;
      metrics=prepared.metrics;
    }else{
      tabletcloudSource=createTabletCloudSource({...common,credentials:input.credentials!,allowUnpagedFallback:true});
      const batch=await preparePdvLegalBatch({
        organizationId:input.organizationId,branchId:input.branchId,window:lease.window,
        source:tabletcloudSource,maxPages:5,maxSales:100,
      });
      stage="storage_mapping";
      storage=batch.sales.map(s=>preparePdvAuditStorageRows(input.organizationId,s));
    }
    if(storage.reduce((n,row)=>n+row.items.length,0)>3000)
      throw new Error("pdv_batch_too_many_items");
    await requireLease();
    stage="commit";
    const stored=await input.queue.commit(lease,storage);
    if(metrics) console.info("pdv_official_sync", {
      organizationId:input.organizationId,branchId:input.branchId,
      windowFrom:lease.window.from,windowTo:lease.window.to,recent:input.recent??true,...metrics,persisted:stored,
    });
    if(stored!==storage.length)return {status:"manual_review",salesStored:0};
    return {status:"committed",salesStored:stored};
  }catch(error){
    if(leaseLost||(error instanceof Error&&error.message==="pdv_lease_lost"))
      return {status:"lease_lost",salesStored:0};
    const message=error instanceof Error?error.message:"";
    // Do not log supplier payloads, credentials, sales or raw exception text.
    // The sanitized stage distinguishes provider decoding from mapping and DB commit.
    const safeCode=/^pdv_[a-z0-9_]{1,60}$/.test(message)?message:"unclassified";
    console.error("pdv_sync_batch_failed",{
      organizationId:input.organizationId,branchId:input.branchId,
      batchId:lease.batchId,stage,reason:safeCode,
    });
    // Diagnose only this already authorized branch; do not repeat current
    // sales probes after both list routes have failed. No raw access payloads.
    if(stage==="provider_read" && message==="pdv_read_failed" && tabletcloudSource){
      const access=await tabletcloudSource.diagnoseAccess();
      console.info("pdv_sync_access_diagnostic",{organizationId:input.organizationId,
        branchId:input.branchId,...access});
      if(leaseLost)return {status:"lease_lost",salesStored:0};
    }
    const known=message==="pdv_rate_limited"
      ? {code:"rate_limited" as const,delay:60,status:"retry_queued" as const}
      :message==="pdv_provider_unavailable" || (stage==="provider_read" && message==="pdv_read_failed")
      ? {code:"provider_unavailable" as const,delay:90,status:"retry_queued" as const}
      :message==="pdv_token_expired"||message==="pdv_auth_rejected"
      ? {code:"token_expired" as const,delay:300,status:"manual_review" as const}
      : {code:"invalid_payload" as const,delay:300,status:"manual_review" as const};
    try{
      const ok=await input.queue.fail(lease,known.code,known.delay);
      return {status:ok?known.status:"lease_lost",salesStored:0};
    }catch{
      return {status:"lease_lost",salesStored:0};
    }
  }
}
