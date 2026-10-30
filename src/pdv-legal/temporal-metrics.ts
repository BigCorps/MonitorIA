/** Reported provider consumption is a lower bound when a lost attempt has
 * unknown usage. It must never be sold as the total infrastructure cost. */
export function aggregateTemporalMetrics(rows: readonly {
  state: string; attempts: number; usage_unknown: boolean; visual: unknown;
}[]) {
  let completed = 0, unknownCostSessions = 0, reportedCostUsd = 0;
  let reportedInputTokens = 0, reportedOutputTokens = 0, reportedProviderCalls = 0;
  let durableAttempts = 0;
  for (const row of rows) {
    if (row.state === "done") completed++;
    durableAttempts += Number.isSafeInteger(row.attempts) && row.attempts >= 0 ? row.attempts : 0;
    const value = row.visual as {analysis?: {usage?: Record<string, unknown>}} | null;
    const usage = value?.analysis?.usage;
    const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
    const cost = usage?.estimatedCostUsd;
    if (finite(cost)) reportedCostUsd += cost;
    if (row.usage_unknown || (row.attempts > 0 && !finite(cost))) unknownCostSessions++;
    if (usage?.status === "known") {
      if (finite(usage.inputTokens)) reportedInputTokens += usage.inputTokens;
      if (finite(usage.outputTokens)) reportedOutputTokens += usage.outputTokens;
    }
    if (usage?.providerCalls === 1) reportedProviderCalls++;
  }
  return {sessions: rows.length, completed, durableAttempts, reportedProviderCalls,
    reportedInputTokens, reportedOutputTokens, reportedCostUsd, unknownCostSessions,
    costComplete: unknownCostSessions === 0,
    infrastructureCostIncluded: false as const, accuracyMeasured: false as const};
}
