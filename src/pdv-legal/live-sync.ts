import { createTabletCloudSource } from "./tabletcloud-source";
import type { TabletCloudCredentials } from "./tabletcloud-api";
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
export async function executeTabletCloudSyncBatch(input:Readonly<{
  organizationId:string;
  authorizedOrganizationId:string|null;
  branchId:string;
  terminalIds:readonly string[];
  credentials:TabletCloudCredentials;
  verifiedTimeZone:string;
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
     !input.verifiedTimeZone)
    return {status:"off",salesStored:0};

  const lease=await input.queue.claim(input.organizationId,input.branchId);
  if(!lease)return {status:"idle",salesStored:0};
  if(lease.organizationId!==input.organizationId||lease.branchId!==input.branchId)
    return {status:"manual_review",salesStored:0};

  const activeLease=lease;
  let leaseLost=false;
  let stage:"provider_read"|"storage_mapping"|"commit"="provider_read";
  let source: ReturnType<typeof createTabletCloudSource> | undefined;
  async function requireLease(){
    if(!(await input.queue.renew(activeLease))){
      leaseLost=true;
      throw new Error("pdv_lease_lost");
    }
  }
  try{
    source=createTabletCloudSource({
      organizationId:input.organizationId,
      authorizedOrganizationId:input.organizationId,
      branchId:input.branchId,
      terminalIds:input.terminalIds,
      supplierScopeVerified:true,
      verifiedTimeZone:input.verifiedTimeZone,
      credentials:input.credentials,
      beforeRequest:requireLease,
      reserveRequestSlot:input.reserveGlobalSlot,
      request:input.request,
      allowUnpagedFallback:true,
    });
    const batch=await preparePdvLegalBatch({
      organizationId:input.organizationId,
      branchId:input.branchId,
      window:lease.window,
      source,
      maxPages:5,
      maxSales:100,
    });
    stage="storage_mapping";
    const storage=batch.sales.map(s=>preparePdvAuditStorageRows(input.organizationId,s));
    if(storage.reduce((n,row)=>n+row.items.length,0)>3000)
      throw new Error("pdv_batch_too_many_items");
    await requireLease();
    stage="commit";
    const stored=await input.queue.commit(lease,storage);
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
    // A stuck historical window must be distinguished from a provider-wide outage.
    // One read-only page per failed historical attempt; all existing lease and
    // distributed budget protections apply. Never commit or advance checkpoint here.
    if(stage==="provider_read" && message==="pdv_read_failed" && source &&
       Date.now()-Date.parse(lease.window.to)>35*60_000){
      try{
        const to=Date.now()-60_000;
        const probe=await source.list({from:new Date(to-180_000).toISOString(),
          to:new Date(to).toISOString(),recheck:true},input.branchId,null);
        console.info("pdv_sync_recent_probe",{organizationId:input.organizationId,
          branchId:input.branchId,status:"read_ok",references:probe.references.length,
          hasNextPage:probe.nextCursor!==null});
      }catch(probeError){
        const code=probeError instanceof Error && /^pdv_[a-z0-9_]{1,60}$/.test(probeError.message)
          ? probeError.message : "unclassified";
        console.warn("pdv_sync_recent_probe",{organizationId:input.organizationId,
          branchId:input.branchId,status:"read_failed",reason:code});
      }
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
