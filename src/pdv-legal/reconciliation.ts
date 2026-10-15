import type { PdvLegalSale } from "./contract";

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
  | { status: "inconclusive"; reason: "visibility" | "clock" | "sale_missing" | "ambiguous" | "sale_unfinished" }
  | { status: "matched" | "review"; saleKey: string; registeredUnits: number; observedUnits: number; difference: number };

/** Correlaciona de modo conservador: mais de uma venda candidata nunca vira acusação/aviso. */
export function compareCheckout(
  visual: VisualCheckout,
  sales: readonly PdvLegalSale[],
): CheckoutComparison {
  if (visual.observedUnits === null || !Number.isInteger(visual.observedUnits) ||
      visual.observedUnits < 0 || visual.countConfidence < 0.9)
    return { status: "inconclusive", reason: "visibility" };
  const offset = visual.clockOffsetSeconds;
  const start = Date.parse(visual.startedAt);
  const end = Date.parse(visual.endedAt);
  if (![start, end, offset].every(Number.isFinite) || end < start ||
      Math.abs(offset) > 24 * 3600) return { status: "inconclusive", reason: "clock" };
  const matches = sales.filter(sale => {
    if (sale.branchId !== visual.branchId || sale.terminalId !== visual.terminalId) return false;
    // dtAbertura só tem precisão de minuto; tolerância explícita de 60 segundos.
    const opened = sale.openedAt ? Date.parse(sale.openedAt) : NaN;
    const closed = sale.receivedAt ? Date.parse(sale.receivedAt) : NaN;
    return Number.isFinite(opened) && Number.isFinite(closed) &&
      opened <= end + offset * 1000 + 60_000 &&
      closed >= start + offset * 1000 - 60_000;
  });
  if (!matches.length) return { status: "inconclusive", reason: "sale_missing" };
  if (matches.length !== 1) return { status: "inconclusive", reason: "ambiguous" };
  const sale = matches[0]!;
  if (sale.zeroTotalCandidate || sale.reversed || !sale.receivedAt)
    return { status: "inconclusive", reason: "sale_unfinished" };
  const diff = visual.observedUnits - sale.registeredUnits;
  return {
    status: diff === 0 ? "matched" : "review",
    saleKey: sale.externalKey,
    registeredUnits: sale.registeredUnits,
    observedUnits: visual.observedUnits,
    difference: diff,
  };
}
