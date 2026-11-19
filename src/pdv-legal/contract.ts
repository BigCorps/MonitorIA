/**
 * Contrato de leitura mínimo para a fase A do PDV Legal.
 * Os modelos provêm de amostras relatadas pelo integrador; o Swagger original
 * e respostas autenticadas ainda precisam de homologação. Não persistir o DTO.
 */
export type PdvLegalSaleItem = {
  reference: string | null;
  productCode: string | null;
  /** Descrição de item do próprio cupom; nunca inferida pela IA. */
  productName?: string | null;
  quantity: number;
  cancelled: boolean;
  movedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
};

export type PdvLegalSale = {
  externalKey: string;
  saleId: string;
  branchId: string;
  terminalId: string;
  pointOfSaleId: string | null;
  openedAt: string | null;
  receivedAt: string | null;
  reversedAt: string | null;
  hasCancellation: boolean;
  reversed: boolean;
  zeroTotalCandidate: boolean;
  totalAmount: number | null;
  cancelledAmount: number | null;
  paymentRecorded: boolean;
  items: PdvLegalSaleItem[];
  registeredUnits: number;
  cancelledUnits: number;
};

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}
function first(row: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (row[key] !== undefined && row[key] !== null) return row[key];
  }
  return null;
}
function scalar(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const result = String(value).trim();
  return result.length && result.length <= 120 ? result : null;
}
function fiscalProductName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f\ud800-\udfff]/gu, " ").replace(/\s+/g, " ").trim();
  return Array.from(cleaned).slice(0, 150).join("").trimEnd() || null;
}
function number(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value.trim())) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
function positiveQuantity(value: unknown): number {
  const parsed = number(value);
  if (parsed === null || parsed < 0 || parsed > 100000 || !Number.isFinite(parsed)) {
    throw new Error("pdv_item_quantity_invalid");
  }
  return parsed;
}
function yes(value: unknown): boolean {
  return value === true || value === 1 || value === "true" || value === "1";
}
/** Nunca interpretar 0001-01-01 como data real nem inventar fuso horário. */
export function pdvDate(value: unknown): string | null {
  const date = scalar(value);
  if (!date || /^0001-01-01(?:[T\s]|$)/.test(date)) return null;
  if (!/^\d{4}-\d{2}-\d{2}(?:[T\s].+)?$/.test(date)) return null;
  return date;
}
export function normalizePdvLegalSale(payload: unknown, branchHint?: string): PdvLegalSale {
  const row = record(payload);
  const saleId = scalar(first(row, "vendaId"));
  const branchId = scalar(first(row, "codFilial", "lojaId", "filialId")) ?? branchHint ?? null;
  const terminalId = scalar(first(row, "terminalId"));
  if (!saleId || !branchId || !terminalId) throw new Error("pdv_sale_key_incomplete");
  if (!Array.isArray(row.itens)) throw new Error("pdv_sale_items_not_loaded");
  const items = row.itens.map((candidate): PdvLegalSaleItem => {
    const item = record(candidate);
    return {
      reference: scalar(first(item, "codRef")),
      productCode: scalar(first(item, "codProduto")),
      productName: fiscalProductName(item.nomeProduto),
      quantity: positiveQuantity(first(item, "quantidade")),
      cancelled: yes(first(item, "isCancelado")),
      movedAt: pdvDate(first(item, "dtMovimento")),
      cancelledAt: pdvDate(first(item, "dtCancelamento")),
      // Motivo textual pode conter dados pessoais; não persistir sem catálogo fechado homologado.
      cancellationReason: null,
    };
  });
  const totalAmount = number(first(row, "valorTotal"));
  return {
    externalKey: [branchId, terminalId, saleId].map(encodeURIComponent).join(":"),
    saleId, branchId, terminalId,
    pointOfSaleId: scalar(first(row, "pontoVendaId")),
    openedAt: pdvDate(first(row, "dtAbertura")),
    receivedAt: pdvDate(first(row, "dtRecebimento")),
    reversedAt: pdvDate(first(row, "dtEstorno")),
    hasCancellation: yes(first(row, "isCancelado")), // NÃO significa venda integralmente cancelada
    reversed: yes(first(row, "isEstornado")),
    zeroTotalCandidate: totalAmount === 0, // não afirma pagamento/desistência
    totalAmount,
    cancelledAmount: number(first(row, "valorCancelamento")),
    paymentRecorded: Array.isArray(row.formaPgtos) && row.formaPgtos.length > 0,
    items,
    registeredUnits: items.reduce((n, item) => n + (item.cancelled ? 0 : item.quantity), 0),
    cancelledUnits: items.reduce((n, item) => n + (item.cancelled ? item.quantity : 0), 0),
  };
}
