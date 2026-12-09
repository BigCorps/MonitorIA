import { requestPdvClientCredentials, readPdvSalesPage, readPdvSaleDetail } from "./official-api";
import { createPdvTokenLease, withPdvToken } from "./token-lease";
import type { PdvBatchSource } from "./sync-batch";
import { instantFromPdvLocal,pdvWindowInstantWithOffset } from "./provider-time";

/** Explicit factory only. No routes, cron, secrets lookup or implicit activation.
 * A distinct instance is required per organization/connection. Scope must come
 * from trusted server configuration, never the browser form or JWT user_metadata.
 */
export function createOfficialPdvSource(input: Readonly<{
  organizationId: string;
  authorizedOrganizationId: string;
  branchId: string;
  terminalIds: readonly string[];
  supplierScopeVerified: boolean;
  verifiedTimeZone: string;
  credentials: Readonly<{ code: string; apiToken: string; clientId: string }>;
  beforeRequest(): Promise<void>;
  reserveRequestSlot(): Promise<void>;
  request?: typeof fetch;
}>): PdvBatchSource {
  if (!input.organizationId || input.organizationId !== input.authorizedOrganizationId ||
      !input.supplierScopeVerified || !input.verifiedTimeZone || input.credentials.code!==input.branchId || !/^[1-9]\d{0,9}$/.test(input.branchId) ||
      !input.terminalIds.length || input.terminalIds.some(id => !/^[a-zA-Z0-9:_-]{1,60}$/.test(id)))
    throw new Error("pdv_source_scope_invalid");
  const branchId = input.branchId, terminals = new Set(input.terminalIds);
  const credentials = { ...input.credentials },tz=input.verifiedTimeZone;
  const localDate=(value:string|null)=>instantFromPdvLocal(value,tz);
  // Every actual HTTP request, including OAuth and a 401 retry, reserves budget.
  const request: typeof fetch = async (url, init) => {
    await input.beforeRequest();
    await input.reserveRequestSlot();
    return (input.request ?? fetch)(url, init);
  };
  const lease = createPdvTokenLease(() => requestPdvClientCredentials(credentials, request));
  return {
    beforeRequest: input.beforeRequest,
    async list(window, branch, cursor) {
      if (branch !== branchId) throw new Error("pdv_batch_branch_or_key_invalid");
      const providerWindow={...window,from:pdvWindowInstantWithOffset(window.from,tz),to:pdvWindowInstantWithOffset(window.to,tz)};
      const page = await withPdvToken(lease, token =>
        readPdvSalesPage({ accessToken: token, clientId: credentials.clientId }, providerWindow, branch, cursor, request));
      return { ...page, references: page.references.filter(ref => terminals.has(ref.terminalId)) };
    },
    async details(ref) {
      if (ref.branchId !== branchId || !terminals.has(ref.terminalId))
        throw new Error("pdv_batch_branch_or_key_invalid");
      const sale = await withPdvToken(lease, token => readPdvSaleDetail(
        { accessToken: token, clientId: credentials.clientId }, ref, branchId, request));
      // Existing batch normalizer receives a minimal compatible DTO, never raw PII.
      return { vendaId: sale.saleId, lojaId: sale.branchId, terminalId: sale.terminalId,
        pontoVendaId: sale.pointOfSaleId, dtAbertura: localDate(sale.openedAt), dtRecebimento: localDate(sale.receivedAt),
        dtEstorno: localDate(sale.reversedAt), isCancelado: sale.hasCancellation, isEstornado: sale.reversed,
        valorTotal: sale.totalAmount, valorCancelamento: sale.cancelledAmount,
        formaPgtos: sale.paymentRecorded ? [{}] : [],
        itens: sale.items.map(item => ({ codRef: item.reference, codProduto: item.productCode,
          nomeProduto:item.productName??null, quantidade: item.quantity, isCancelado: item.cancelled,
          dtMovimento: localDate(item.movedAt), dtCancelamento: localDate(item.cancelledAt) })) };
    },
  };
}
