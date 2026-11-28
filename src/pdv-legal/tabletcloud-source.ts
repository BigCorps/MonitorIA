import { requestTabletCloudToken, readTabletCloudSalesPage, readTabletCloudSale, readTabletCloudBranches, readTabletCloudAccessSummary, type TabletCloudCredentials } from "./tabletcloud-api";
import { createPdvTokenLease, withPdvToken } from "./token-lease";
import type { PdvBatchSource } from "./sync-batch";
import { instantFromPdvLocal } from "./provider-time";

/** Explicit TabletCloud selection only, after user authorization. Never fallback
 * between provider hosts or share an OAuth token between organizations.
 * This factory performs no I/O until called by an explicitly authorized executor.
 */
export function createTabletCloudSource(input: Readonly<{
  organizationId: string; authorizedOrganizationId: string;
  branchId: string; terminalIds: readonly string[];
  supplierScopeVerified: boolean; verifiedTimeZone: string;
  credentials: TabletCloudCredentials;
  beforeRequest(): Promise<void>; reserveRequestSlot(): Promise<void>;
  request?: typeof fetch;
  allowUnpagedFallback?: boolean;
}>): PdvBatchSource & { diagnoseAccess(): Promise<{branchVisible:boolean|null;branchCheck:string;accessCheck:string;companyMatches:boolean|null;branchMatches:boolean|null;production:boolean|null;master:boolean|null}> } {
  if (!input.organizationId || input.organizationId !== input.authorizedOrganizationId ||
      !input.supplierScopeVerified || !/^[1-9]\d{0,9}$/.test(input.branchId) ||
      !input.terminalIds.length || input.terminalIds.some(value => !/^[A-Fa-f0-9]{12}$/.test(value)) ||
      !input.verifiedTimeZone) throw new Error("pdv_source_scope_invalid");
  const branchId = input.branchId, terminals = new Set(input.terminalIds.map(value => value.toUpperCase()));
  const credentials = { ...input.credentials }, timeZone = input.verifiedTimeZone;
  const request: typeof fetch = async (url, init) => {
    await input.beforeRequest();
    await input.reserveRequestSlot();
    return (input.request ?? fetch)(url, init);
  };
  const lease = createPdvTokenLease(() => requestTabletCloudToken(credentials, request));
  return {
    beforeRequest: input.beforeRequest,
    async diagnoseAccess(){
      const safe=(e:unknown)=>e instanceof Error&&/^pdv_[a-z0-9_]{1,60}$/.test(e.message)?e.message:"unclassified";
      let branchVisible:boolean|null=null,branchCheck="read_ok",accessCheck="read_ok";
      let summary:{companyMatches:boolean|null;branchMatches:boolean|null;production:boolean|null;master:boolean|null}={companyMatches:null,branchMatches:null,production:null,master:null};
      try{
        const branches=await withPdvToken(lease,token=>readTabletCloudBranches(token,[branchId],request));
        branchVisible=branches.some(b=>b.code===branchId);
      }catch(e){branchCheck=safe(e);}
      if(branchCheck==="pdv_lease_lost"||branchCheck==="pdv_rate_limited"||branchCheck==="pdv_budget_disabled")
        return {branchVisible,branchCheck,accessCheck:"not_attempted",...summary};
      try{summary=await withPdvToken(lease,token=>readTabletCloudAccessSummary(token,credentials.code,branchId,request));}
      catch(e){accessCheck=safe(e);}
      return {branchVisible,branchCheck,accessCheck,...summary};
    },
    async list(window, branch, cursor) {
      if (branch !== branchId) throw new Error("pdv_batch_branch_or_key_invalid");
      const page = await withPdvToken(lease, token => readTabletCloudSalesPage(token, window, branch, cursor, timeZone, request, input.allowUnpagedFallback===true));
      return { ...page, references: page.references.filter(ref => terminals.has(ref.terminalId)) };
    },
    async details(ref) {
      if (ref.branchId !== branchId || !terminals.has(ref.terminalId.toUpperCase())) throw new Error("pdv_batch_branch_or_key_invalid");
      const sale=await withPdvToken(lease, token =>
        readTabletCloudSale(token, {...ref,terminalId:ref.terminalId.toUpperCase()},branchId,request));
      // O fornecedor transmite horários locais sem offset. Nunca converter com
      // o timezone implícito do servidor: usar só fuso homologado em ambiente.
      return {
        ...sale,
        dtAbertura:instantFromPdvLocal(sale.dtAbertura??null,timeZone),
        dtRecebimento:instantFromPdvLocal(sale.dtRecebimento??null,timeZone),
        dtEstorno:instantFromPdvLocal(sale.dtEstorno??null,timeZone),
        itens:sale.itens.map(item=>({
          ...item,
          dtMovimento:instantFromPdvLocal(item.dtMovimento??null,timeZone),
          dtCancelamento:instantFromPdvLocal(item.dtCancelamento??null,timeZone),
        })),
      };
    },
  };
}
