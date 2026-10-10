export type EvidenceMatch = { matchType: "lexical" | "semantic" | "hybrid";
  basis: "correspondence" | "visual_classification" };

export function evidenceMatches(data: unknown, operations: Array<{ id: string; apparentAgeGroup: string | null }>) {
  const matches: Record<string, EvidenceMatch> = {};
  const results = (data as any)?.operationResults ?? {};
  for (const operation of operations) {
    const payload = results[operation.id];
    if (!Array.isArray(payload?.events)) continue;
    for (const event of payload.events) {
      if (!event || typeof event.id !== "string" || !["lexical", "semantic", "hybrid"].includes(event.matchType)) continue;
      const old = matches[event.id];
      const matchType = old && old.matchType !== event.matchType ? "hybrid" : event.matchType;
      matches[event.id] = { matchType, basis: operation.apparentAgeGroup && payload.recoveryMatchType !== "text_only"
        ? "visual_classification" : old?.basis ?? "correspondence" };
    }
  }
  return matches;
}

export function evidenceMatchLabel(match?: EvidenceMatch) {
  if (!match) return null;
  const label = { lexical: "Palavras", semantic: "Significado", hybrid: "Palavras e significado" }[match.matchType];
  return `${label} · ${match.basis === "visual_classification" ? "classificação visual provável" : "correspondência"}`;
}

export function parseEvidenceMatches(value: unknown): Record<string, EvidenceMatch> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([id, match]: [string, any]) =>
    /^[0-9a-f-]{36}$/i.test(id) && match && ["lexical", "semantic", "hybrid"].includes(match.matchType) &&
    ["correspondence", "visual_classification"].includes(match.basis))) as Record<string, EvidenceMatch>;
}
