import type { PdvSaleReference } from "./sync-batch";

/**
 * Amostragem diagnóstica limitada. Não é conciliação e não presume a ordenação
 * das vendas recebidas do fornecedor.
 */
export function choosePilotSalesForInspection(
  references: readonly PdvSaleReference[],
  authorizedTerminalIds: readonly string[],
  edgeSize = 2,
) {
  if (edgeSize !== 2 || authorizedTerminalIds.length !== 2 ||
      new Set(authorizedTerminalIds).size !== 2 ||
      authorizedTerminalIds.some(id => !/^[A-F0-9]{12}$/.test(id))) {
    throw new Error("pdv_pilot_diagnostic_scope_invalid");
  }

  const selected: PdvSaleReference[] = [];
  const counts: Record<string, number> = {};
  const seen = new Set<string>();

  for (const terminalId of authorizedTerminalIds) {
    const authorized = references.filter(
      ref => ref.terminalId === terminalId,
    );
    counts[terminalId] = authorized.length;
    for (const ref of [...authorized.slice(0, edgeSize), ...authorized.slice(-edgeSize)]) {
      const key = ref.branchId + ":" + ref.terminalId + ":" + ref.vendaId;
      if (seen.has(key)) continue;
      seen.add(key);
      selected.push(ref);
    }
  }

  return {
    counts,
    selected,
    sampled: selected.length,
    skipped: Math.max(0, references.filter(ref =>
      authorizedTerminalIds.includes(ref.terminalId)).length - selected.length),
  };
}
