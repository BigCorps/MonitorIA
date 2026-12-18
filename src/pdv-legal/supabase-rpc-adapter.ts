import type { LeasedPdvBatch, PdvBatchQueue } from "./sync-iteration";
import type { PdvAuditStorageRows } from "./storage-rows";

/**
 * Adaptador de contrato para RPCs Supabase restritas ao service_role.
 * NÃO importa createAdminClient nem registra endpoint/cron. Um worker futuro
 * poderá injetar seu cliente de servidor APÓS homologação/autorização.
 */
export type PdvInternalRpc = (
  operation:
    | "pdv_legal_claim_batch"
    | "pdv_legal_claim_recent_batch"
    | "pdv_legal_renew_batch_lease"
    | "pdv_legal_release_failed_batch"
    | "pdv_legal_commit_prepared_batch"
    | "pdv_legal_try_reserve_read_slot"
    | "pdv_legal_try_reserve_scoped_read_slot",
  args: Readonly<Record<string, string | number | readonly object[]>>,
) => Promise<{ data: unknown; error: unknown }>;

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const branch=/^[a-zA-Z0-9_-]{1,30}$/;
function fail(code: string): never { throw new Error(code); }
async function call(rpc:PdvInternalRpc,name:Parameters<PdvInternalRpc>[0],args:Parameters<PdvInternalRpc>[1]):Promise<unknown>{
  try{
    const result=await rpc(name,args);
    // Nunca propagar erro bruto do banco: pode conter payload do fornecedor.
    if(!result||result.error) fail("pdv_rpc_unavailable");
    return result.data;
  }catch{fail("pdv_rpc_unavailable");}
}
function object(data:unknown):Record<string,unknown>|null{
  return data!==null&&typeof data==="object"&&!Array.isArray(data)?data as Record<string,unknown>:null;
}
function leaseDate(input:unknown):string{
  if(typeof input!=="string"||!/(?:Z|[+-]\d{2}:\d{2})$/i.test(input)||
     !Number.isFinite(Date.parse(input)))fail("pdv_rpc_lease_invalid");
  return new Date(Date.parse(input)).toISOString();
}
function leaseOk(l:LeasedPdvBatch):boolean{
  return uuid.test(l.organizationId)&&uuid.test(l.batchId)&&uuid.test(l.leaseToken)&&
    branch.test(l.branchId);
}
export function makePdvInternalQueue(rpc:PdvInternalRpc,lane:"history"|"recent"="history"): PdvBatchQueue {
  return {
    async claim(organizationId,branchId){
      if(!uuid.test(organizationId)||!branch.test(branchId))fail("pdv_rpc_scope_invalid");
      const raw=await call(rpc,lane==="recent"?"pdv_legal_claim_recent_batch":"pdv_legal_claim_batch",{
        p_organization_id:organizationId,p_branch_code:branchId,p_lease_seconds:90,
      });
      if(!Array.isArray(raw)||raw.length>1)fail("pdv_rpc_lease_invalid");
      if(raw.length===0)return null;
      const value=object(raw[0]);
      if(!value||!uuid.test(String(value.out_batch_id))||
          !uuid.test(String(value.out_lease_token))||
          !Number.isInteger(value.out_attempt_count)||Number(value.out_attempt_count)<1||
          Number(value.out_attempt_count)>4)fail("pdv_rpc_lease_invalid");
      const from=leaseDate(value.out_window_from),to=leaseDate(value.out_window_to);
      if(Date.parse(to)<=Date.parse(from))fail("pdv_rpc_lease_invalid");
      return {
        organizationId,branchId,
        batchId:String(value.out_batch_id),
        leaseToken:String(value.out_lease_token),
        window:{from,to,recheck:false},
      };
    },
    async renew(lease){
      if(!leaseOk(lease))return false;
      const raw=await call(rpc,"pdv_legal_renew_batch_lease",{
        p_organization_id:lease.organizationId,p_batch_id:lease.batchId,
        p_lease_token:lease.leaseToken,p_lease_seconds:90,
      });
      if(typeof raw!=="boolean")fail("pdv_rpc_response_invalid");
      return raw;
    },
    async commit(lease,sales){
      if(!leaseOk(lease)||sales.length>500)fail("pdv_rpc_input_invalid");
      const items=sales.flatMap(x=>x.items);
      if(items.length>3000||sales.some(x=>
        x.sale.organization_id!==lease.organizationId||
        x.sale.branch_code!==lease.branchId||
        x.items.some(i=>i.organization_id!==lease.organizationId||
          i.branch_code!==lease.branchId)))fail("pdv_rpc_scope_invalid");
      const raw=await call(rpc,"pdv_legal_commit_prepared_batch",{
        p_organization_id:lease.organizationId,p_branch_code:lease.branchId,
        p_batch_id:lease.batchId,p_lease_token:lease.leaseToken,
        p_sales:sales.map(x=>x.sale),p_items:items,
      });
      if(typeof raw!=="number"||!Number.isInteger(raw)||raw<0||raw>sales.length)
        fail("pdv_rpc_response_invalid");
      return raw;
    },
    async fail(lease,code,delaySeconds){
      if(!leaseOk(lease)||!Number.isInteger(delaySeconds)||
         delaySeconds<30||delaySeconds>3600)return false;
      const raw=await call(rpc,"pdv_legal_release_failed_batch",{
        p_organization_id:lease.organizationId,p_batch_id:lease.batchId,
        p_lease_token:lease.leaseToken,p_failure_code:code,p_delay_seconds:delaySeconds,
      });
      if(typeof raw!=="boolean")fail("pdv_rpc_response_invalid");
      return raw;
    },
  };
}
export function makePdvGlobalReadBudget(rpc:PdvInternalRpc,organizationId:string){
  if(!uuid.test(organizationId))fail("pdv_rpc_scope_invalid");
  return async function acquireGlobalReadSlot():Promise<void>{
    const raw=await call(rpc,"pdv_legal_try_reserve_read_slot",{p_organization_id:organizationId});
    if(raw!==true)throw new Error(raw===false?"pdv_rate_limited":"pdv_rpc_response_invalid");
  };
}

/** Official configured branches must revalidate the exact enabled revision on every attempt. */
export function makePdvScopedReadBudget(
  rpc: PdvInternalRpc, organizationId: string, scope: Readonly<{branchId: string; updatedAt: string}>,
) {
  if (!uuid.test(organizationId) || !/^[1-9]\d{0,9}$/.test(scope.branchId) ||
      !/(?:Z|[+-]\d{2}:\d{2})$/i.test(scope.updatedAt) || !Number.isFinite(Date.parse(scope.updatedAt)))
    fail("pdv_rpc_scope_invalid");
  return async function acquireScopedReadSlot(): Promise<void> {
    // Preserve the original revision string (Postgres timestamps may contain
    // microseconds); do not round it through Date.toISOString().
    const raw = await call(rpc, "pdv_legal_try_reserve_scoped_read_slot", {
      p_organization_id: organizationId, p_branch_code: scope.branchId,
      p_expected_updated_at: scope.updatedAt,
    });
    if (raw === "reserved") return;
    if (raw === "lease_lost") fail("pdv_lease_lost");
    if (raw === "rate_limited") fail("pdv_rate_limited");
    fail("pdv_rpc_response_invalid");
  };
}
