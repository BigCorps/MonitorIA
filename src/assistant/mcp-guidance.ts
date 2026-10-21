import type { AssistantPlanV2 } from "./v2-contracts";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Only mark demonstrably insufficient answers. Missing event evidence alone
 * is not insufficient: aggregated counts and status reports may be conclusive.
 * This is presentation metadata, never an authorization or retrieval decision.
 */
export function assistantMaySuggestMcp(input: {
  plan: AssistantPlanV2;
  retrievedData: unknown;
  response: string;
}): boolean {
  const data = record(input.retrievedData);
  const coverage = String(record(data.coverage).dataState ?? "");
  if (coverage === "NO_COVERAGE" || coverage === "FEATURE_DISABLED") return true;

  // Do not recommend external AI for disallowed age inference or other limits.
  if (input.plan.plannerNotes.includes("adolescent:unsupported_separate_class")) return false;

  const operations = record(data.operationResults);
  const emptyOperations = input.plan.operations.map(op => {
    const result = record(operations[op.id]);
    if (!Object.prototype.hasOwnProperty.call(operations, op.id)) return false;
    if (op.kind === "search_events") {
      if (result.totalIsExact === false) return false;
      const count = numeric(result.total) ?? numeric(result.totalFound);
      return count === 0 && (!Array.isArray(result.events) || result.events.length === 0);
    }
    if (op.kind === "camera_health_history") {
      return numeric(record(result.summary).incidentCount) === 0;
    }
    if (op.kind === "attention_summary") {
      return ["alerts", "deviations", "healthIncidents"].every(
        key => Array.isArray(result[key]) && (result[key] as unknown[]).length === 0,
      );
    }
    if (op.kind === "visual_state") {
      return Array.isArray(result.transitions) && result.transitions.length === 0
        && Array.isArray(result.currentStates) && result.currentStates.length === 0;
    }
    return false;
  });
  if (emptyOperations.length && emptyOperations.every(Boolean)) return true;

  // Last resort for a safe but explicitly inconclusive generated answer.
  return /^não (?:tenho|encontrei) (?:dados|registros|evidências) suficientes/i.test(input.response.trim());
}
