import { normalizePdvLegalSale, type PdvLegalSale } from "./contract";
import { pdvSaleIdempotencyKey, type SyncWindow } from "./sync-plan";

/**
 * Preparação de um lote completo e minimizado. NÃO faz requests ao fornecedor,
 * persiste, abre conexão, ou movimenta checkpoint. Callbacks somente no teste
 * e no futuro worker homologado, que deve adquirir rate-limit GLOBAL/lease.
 */
export type PdvSaleReference = Readonly<{
  vendaId: string;
  terminalId: string;
  branchId: string;
}>;

export type PdvListingPage = Readonly<{
  references: readonly PdvSaleReference[];
  nextCursor: string | null;
}>;

export type PdvBatchSource = Readonly<{
  list(window: SyncWindow, branchId: string, cursor: string | null): Promise<PdvListingPage>;
  details(reference: PdvSaleReference): Promise<unknown>;
  /** Lease/budget distribuído por credencial: sem esse callback não prosseguir. */
  beforeRequest(): Promise<void>;
}>;

export type PdvPreparedBatch = Readonly<{
  sales: readonly PdvLegalSale[];
  requestCount: number;
  pages: number;
  complete: true;
}>;

function validKey(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 &&
    value.length <= 120 && !/[\r\n]/.test(value);
}

export async function preparePdvLegalBatch(input: Readonly<{
  organizationId: string;
  branchId: string;
  window: SyncWindow;
  source: PdvBatchSource;
  maxPages?: number;
  maxSales?: number;
}>): Promise<PdvPreparedBatch> {
  const { organizationId, branchId, window, source } = input;
  const maxPages = input.maxPages ?? 10;
  const maxSales = input.maxSales ?? 150;
  if (!validKey(organizationId) || !validKey(branchId) ||
      !Number.isInteger(maxPages) || maxPages < 1 || maxPages > 50 ||
      !Number.isInteger(maxSales) || maxSales < 1 || maxSales > 500 ||
      !Number.isFinite(Date.parse(window.from)) ||
      !Number.isFinite(Date.parse(window.to)) ||
      Date.parse(window.to) <= Date.parse(window.from)) {
    throw new Error("pdv_batch_input_invalid");
  }
  const references = new Map<string, PdvSaleReference>();
  const cursors = new Set<string>();
  let cursor: string | null = null, pages = 0, requestCount = 0;
  for (;;) {
    if (pages >= maxPages) throw new Error("pdv_batch_page_limit");
    await source.beforeRequest(); // fail-closed sem orçamento/lease
    const page = await source.list(window, branchId, cursor);
    requestCount++;
    if (!page || !Array.isArray(page.references) ||
        page.references.length > maxSales ||
        (page.nextCursor !== null &&
          (!validKey(page.nextCursor) || page.nextCursor.length > 120))) {
      throw new Error("pdv_batch_page_invalid");
    }
    pages++;
    for (const ref of page.references) {
      if (!ref || !validKey(ref.vendaId) || !validKey(ref.terminalId) ||
          !validKey(ref.branchId) || ref.branchId !== branchId) {
        throw new Error("pdv_batch_branch_or_key_invalid");
      }
      const key = pdvSaleIdempotencyKey({
        organizationId, branchId, terminalId: ref.terminalId, saleId: ref.vendaId,
      });
      references.set(key, ref);
      if (references.size > maxSales) throw new Error("pdv_batch_sale_limit");
    }
    if (page.nextCursor === null) break;
    if (page.nextCursor === cursor || cursors.has(page.nextCursor))
      throw new Error("pdv_batch_cursor_loop");
    cursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }

  const sales: PdvLegalSale[] = [];
  for (const ref of references.values()) {
    await source.beforeRequest();
    const response = await source.details(ref);
    requestCount++;
    const normalized = normalizePdvLegalSale(response);
    if (normalized.branchId !== branchId || normalized.terminalId !== ref.terminalId ||
        normalized.saleId !== ref.vendaId) {
      throw new Error("pdv_batch_detail_mismatch");
    }
    // DTO bruto contém possivelmente dados fiscais/cartões; nunca retorná-lo.
    sales.push(normalized);
  }
  return { sales, requestCount, pages, complete: true };
}
