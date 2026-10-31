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
  async function requireLease(){
    if(!(await input.queue.renew(activeLease))){
      leaseLost=true;
      throw new Error("pdv_lease_lost");
    }
  }
  try{
    const source=createTabletCloudSource({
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
    });
    const batch=await preparePdvLegalBatch({
      organizationId:input.organizationId,
      branchId:input.branchId,
      window:lease.window,
      source,
      maxPages:5,
      maxSales:100,
    });
    const storage=batch.sales.map(s=>preparePdvAuditStorageRows(input.organizationId,s));
    if(storage.reduce((n,row)=>n+row.items.length,0)>3000)
      throw new Error("pdv_batch_too_many_items");
    await requireLease();
    const stored=await input.queue.commit(lease,storage);
    if(stored!==storage.length)return {status:"manual_review",salesStored:0};
    return {status:"committed",salesStored:stored};
  }catch(error){
    if(leaseLost||(error instanceof Error&&error.message==="pdv_lease_lost"))
      return {status:"lease_lost",salesStored:0};
    const message=error instanceof Error?error.message:"";
    const known=message==="pdv_rate_limited"
      ? {code:"rate_limited" as const,delay:60,status:"retry_queued" as const}
      :message==="pdv_provider_unavailable"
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
