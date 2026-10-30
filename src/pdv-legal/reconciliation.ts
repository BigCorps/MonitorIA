import type { PdvLegalSale } from "./contract";

/** Data sem timezone NÃO prova sincronização entre PDV, servidor e câmera. */
function safeEpoch(value: string | null): number {
  if (!value || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return NaN;
  return Date.parse(value);
}

export type VisualCheckout = {
  branchId: string;
  terminalId: string;
  observedUnits: number | null;
  countConfidence: number;
  startedAt: string;
  endedAt: string;
  clockOffsetSeconds: number;
};

export type CheckoutComparison =
  | { status: "inconclusive"; reason: "visibility" | "clock" | "sale_missing" | "ambiguous" | "sale_unfinished" | "quantity_semantics" }
  | { status: "matched" | "review"; saleKey: string; registeredUnits: number; observedUnits: number; difference: number };

/** Correlaciona de modo conservador: mais de uma venda candidata nunca vira acusação/aviso. */
export function compareCheckout(
  visual: VisualCheckout,
  sales: readonly PdvLegalSale[],
): CheckoutComparison {
  if (visual.observedUnits === null || !Number.isInteger(visual.observedUnits) ||
      visual.observedUnits < 0 || !Number.isFinite(visual.countConfidence) ||
      visual.countConfidence > 1 || visual.countConfidence < 0.9)
    return { status: "inconclusive", reason: "visibility" };
  const offset = visual.clockOffsetSeconds;
  const start = safeEpoch(visual.startedAt);
  const end = safeEpoch(visual.endedAt);
  if (![start, end, offset].every(Number.isFinite) || end < start ||
      Math.abs(offset) > 24 * 3600) return { status: "inconclusive", reason: "clock" };
  const scoped = sales.filter(sale =>
    sale.branchId === visual.branchId && sale.terminalId === visual.terminalId);
  if (scoped.some(sale => !Number.isFinite(safeEpoch(sale.openedAt)) ||
                              !Number.isFinite(safeEpoch(sale.receivedAt))))
    return { status: "inconclusive", reason: "clock" };
  const matches = scoped.filter(sale => {
    if (sale.branchId !== visual.branchId || sale.terminalId !== visual.terminalId) return false;
    // dtAbertura só tem precisão de minuto; tolerância explícita de 60 segundos.
    const opened = safeEpoch(sale.openedAt);
    const closed = safeEpoch(sale.receivedAt);
    return Number.isFinite(opened) && Number.isFinite(closed) &&
      closed >= opened && closed-opened<=30*60_000 &&
      opened <= end + offset * 1000 + 60_000 &&
      closed >= start + offset * 1000 - 60_000;
  });
  if (!matches.length) return { status: "inconclusive", reason: "sale_missing" };
  if (matches.length !== 1) return { status: "inconclusive", reason: "ambiguous" };
  const sale = matches[0]!;
  if (sale.zeroTotalCandidate || sale.reversed || !sale.receivedAt || !sale.paymentRecorded)
    return { status: "inconclusive", reason: "sale_unfinished" };
  // Peso/fracionamento não equivale a número de embalagens; revisão apenas manual.
  if (!sale.items.length || !sale.items.every(item => Number.isSafeInteger(item.quantity) && item.quantity >= 0) ||
      !Number.isSafeInteger(sale.registeredUnits) || sale.registeredUnits < 0 ||
      sale.registeredUnits!==sale.items.reduce((sum,item)=>sum+(item.cancelled?0:item.quantity),0) ||
      sale.cancelledUnits!==sale.items.reduce((sum,item)=>sum+(item.cancelled?item.quantity:0),0))
    return { status: "inconclusive", reason: "quantity_semantics" };
  const diff = visual.observedUnits - sale.registeredUnits;
  return {
    status: diff === 0 ? "matched" : "review",
    saleKey: sale.externalKey,
    registeredUnits: sale.registeredUnits,
    observedUnits: visual.observedUnits,
    difference: diff,
  };
}
