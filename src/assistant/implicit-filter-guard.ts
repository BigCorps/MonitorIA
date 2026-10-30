import type { AssistantPlanV2, AssistantHistoryItemV2 } from "./v2-contracts";

/** The model may invent afterConfirmedClosing=false as a default value.
 * A Boolean false is still a restrictive SQL filter and must never be
 * silently added to an ordinary question. Explicit temporal/closing filters
 * and prior conversation constraints remain untouched.
 */
export function removeUnrequestedClosingFilter(
  plan: AssistantPlanV2,
  message: string,
  history: AssistantHistoryItemV2[],
): AssistantPlanV2 {
  const normalized = message.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const named = /\b(fechamento|fechou|fechar|fechado|encerramento|encerrou|expediente|abertura|abriu|antes de abrir|depois de fechar|fora do horario)\b/.test(normalized);
  const preserved = history.some(item => {
    if (item.role !== "assistant" || !item.plan || typeof item.plan !== "object") return false;
    const prior = item.plan as Partial<AssistantPlanV2>;
    return Array.isArray(prior.operations) &&
      prior.operations.some(op => op && typeof op === "object" && op.afterConfirmedClosing !== null && op.afterConfirmedClosing !== undefined);
  });
  if (named || preserved) return plan;
  if (!plan.operations.some(op => op.afterConfirmedClosing !== null)) return plan;
  return { ...plan, operations: plan.operations.map(op =>
    op.afterConfirmedClosing === null ? op : { ...op, afterConfirmedClosing: null }) };
}
