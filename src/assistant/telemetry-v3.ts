/** Aggregate only: no questions, scene text, evidence/session/user/camera IDs. */
export function assistantQueryMetrics(input: { elapsedMs: number; categories: string[];
  coverage: unknown; hybrid: unknown; costUsd: number }) {
  const known = new Set(["period_summary", "search_events", "compare_periods", "routine_deviation",
    "operating_hours", "camera_health_current", "camera_health_history", "cross_camera_sequence",
    "visual_state", "interactions", "continuity_people", "continuity_vehicles", "staff_activity",
    "queue_analysis", "process_summary", "attention_summary"]);
  const hybrid = Array.isArray(input.hybrid) ? input.hybrid : [];
  return { version: 3, latencyMs: Math.max(0, Math.round(input.elapsedMs)),
    categories: [...new Set(input.categories.filter(c => known.has(c)))].slice(0, 6),
    coverage: ["AVAILABLE", "NO_COVERAGE", "PARTIAL_COVERAGE", "STALE_DATA", "FEATURE_DISABLED"].includes(String(input.coverage)) ? String(input.coverage) : "UNKNOWN",
    searches: hybrid.length, noResult: hybrid.filter(m => m?.returnedCount === 0).length,
    semanticTimeout: hybrid.filter(m => m?.fallback === "semantic_timeout").length,
    providerUnavailable: hybrid.filter(m => m?.fallback === "provider_unavailable").length,
    noEmbeddings: hybrid.filter(m => m?.fallback === "no_embeddings").length,
    semanticSelections: hybrid.filter(m => m?.mode === "hybrid").length,
    estimatedCostUsd: Number.isFinite(input.costUsd) && input.costUsd >= 0 ? input.costUsd : 0 };
}
