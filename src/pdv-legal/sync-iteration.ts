import { preparePdvLegalBatch, type PdvBatchSource } from "./sync-batch";
import type { SyncWindow } from "./sync-plan";
import { preparePdvAuditStorageRows, type PdvAuditStorageRows } from "./storage-rows";

/**
 * ORQUESTRADOR EXPERIMENTAL SEM ENTRADA PÚBLICA.
 * Não há endpoint, cron, env ativada, factory de credenciais nem fetch real.
 * Todas as dependências de fila/orçamento devem ser injetadas por um worker
 * futuro, após homologação e autorização específica da Dreams Food.
 */
export type LeasedPdvBatch = Readonly<{
  batchId: string;
  leaseToken: string;
  organizationId: string;
  branchId: string;
  window: SyncWindow;
}>;
export type PdvBatchQueue = Readonly<{
  claim(organizationId: string, branchId: string): Promise<LeasedPdvBatch | null>;
  renew(lease: LeasedPdvBatch): Promise<boolean>;
  /** RPC único: grava vendas, itens e checkpoint com fencing token. */
  commit(lease: LeasedPdvBatch, sales: readonly PdvAuditStorageRows[]): Promise<number>;
  fail(lease: LeasedPdvBatch, code: "rate_limited" | "provider_unavailable" |
    "token_expired" | "invalid_payload" | "manual_review", delaySeconds: number): Promise<boolean>;
}>;
export type PdvBatchReader = Pick<PdvBatchSource, "list" | "details"> & Readonly<{
  /** Aguarda/reserva uma vaga GLOBAL compartilhada entre todas as filiais. */
  acquireGlobalReadSlot(): Promise<void>;
}>;
export type PdvBatchGates = Readonly<{
  requestedOrganizationId: string;
  authorizedPilotOrganizationId: string | null;
  branchId: string;
  formalAuthorizationVerified: boolean;
  exclusiveCredentialVerified: boolean;
  supplierContractVerified: boolean;
  explicitActivationEnabled: boolean;
}>;
export type PdvSyncIteration =
  | { status: "off" | "idle" | "lease_lost" | "retry_queued" | "manual_review"; salesStored: 0 }
  | { status: "committed"; salesStored: number };

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function authorized(gates: PdvBatchGates): boolean {
  return gates.explicitActivationEnabled === true &&
    gates.formalAuthorizationVerified === true &&
    gates.exclusiveCredentialVerified === true &&
    gates.supplierContractVerified === true &&
    uuid.test(gates.requestedOrganizationId) &&
    gates.authorizedPilotOrganizationId === gates.requestedOrganizationId &&
    /^[a-zA-Z0-9_-]{1,30}$/.test(gates.branchId);
}
function classify(error: unknown): {
  code: "rate_limited" | "provider_unavailable" | "token_expired" | "invalid_payload" | "manual_review";
  delay: number; status: "retry_queued" | "manual_review";
} {
  const msg=error instanceof Error?error.message:"";
  if(msg==="pdv_rate_limited") return {code:"rate_limited",delay:30,status:"retry_queued"};
  if(msg==="pdv_provider_unavailable") return {code:"provider_unavailable",delay:60,status:"retry_queued"};
  if(msg==="pdv_token_expired") return {code:"token_expired",delay:300,status:"manual_review"};
  return {code:"invalid_payload",delay:3600,status:"manual_review"};
}

/** Sem qualquer chamada de I/O quando os gates estiverem OFF. */
export async function executeOnePdvSyncIteration(input: Readonly<{
  gates: PdvBatchGates;
  queue: PdvBatchQueue;
  reader: PdvBatchReader;
}>): Promise<PdvSyncIteration> {
  if (!authorized(input.gates)) return {status:"off",salesStored:0};
  const { requestedOrganizationId: organizationId,branchId }=input.gates;
  const lease=await input.queue.claim(organizationId,branchId);
  if (!lease) return {status:"idle",salesStored:0};
  if (lease.organizationId!==organizationId || lease.branchId!==branchId ||
      !uuid.test(lease.batchId) || !uuid.test(lease.leaseToken)) {
    // O claim retornou dados inválidos: nenhum request, nenhum commit.
    return {status:"manual_review",salesStored:0};
  }
  let leaseLost=false;
  try {
    const source:PdvBatchSource={
      list:input.reader.list,
      details:input.reader.details,
      beforeRequest:async()=>{
        if (!(await input.queue.renew(lease))) {
          leaseLost=true;
          throw new Error("pdv_lease_lost");
        }
        await input.reader.acquireGlobalReadSlot();
      },
    };
    const batch=await preparePdvLegalBatch({
      organizationId,branchId,window:lease.window,source,maxPages:10,maxSales:150,
    });
    const safe=batch.sales.map(sale=>preparePdvAuditStorageRows(organizationId,sale));
    // Um lote acima de 3000 itens deve falhar fechado antes da gravação.
    if(safe.reduce((count,item)=>count+item.items.length,0)>3000)
      throw new Error("pdv_batch_too_many_items");
    if (!(await input.queue.renew(lease))) {
      leaseLost=true;
      throw new Error("pdv_lease_lost");
    }
    const stored=await input.queue.commit(lease,safe);
    if (!Number.isInteger(stored) || stored!==safe.length)
      return {status:"manual_review",salesStored:0};
    return {status:"committed",salesStored:stored};
  }catch(error){
    if (leaseLost || (error instanceof Error && error.message==="pdv_lease_lost"))
      return {status:"lease_lost",salesStored:0};
    const retry=classify(error);
    // Nunca registrar o texto da resposta/erro do fornecedor; só enum sanitizado.
    try {
      const saved=await input.queue.fail(lease,retry.code,retry.delay);
      return {status:saved?retry.status:"lease_lost",salesStored:0};
    }catch{
      return {status:"lease_lost",salesStored:0};
    }
  }
}
