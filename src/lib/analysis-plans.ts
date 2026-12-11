export const CAMERA_ANALYSIS_PLANS = {
  basic: {
    code: "basic",
    label: "Econômico",
    description:
      "Até três quadros em uma análise compacta para áreas de menor movimento.",
    captureIntervalSeconds: 3,
    consolidationIntervalSeconds: 60,
    motionStartThreshold: 1.5,
    motionContinueThreshold: 0.75,
    eventCloseAfterSeconds: 45,
    motionStartConsecutiveFrames: 3,
    motionEndConsecutiveFrames: 4,
    motionCooldownSeconds: 15,
  },
  standard: {
    code: "standard",
    label: "Equilibrado",
    description:
      "Até três quadros e equilíbrio entre contexto, precisão e custo.",
    captureIntervalSeconds: 1,
    consolidationIntervalSeconds: 10,
    motionStartThreshold: 1.25,
    motionContinueThreshold: 0.6,
    eventCloseAfterSeconds: 20,
    motionStartConsecutiveFrames: 3,
    motionEndConsecutiveFrames: 6,
    motionCooldownSeconds: 10,
  },
  intensive: {
    code: "intensive",
    label: "Detalhado",
    description:
      "Até quatro quadros para reconstruir acontecimentos rápidos ou críticos.",
    captureIntervalSeconds: 1,
    consolidationIntervalSeconds: 5,
    motionStartThreshold: 1,
    motionContinueThreshold: 0.5,
    eventCloseAfterSeconds: 25,
    motionStartConsecutiveFrames: 3,
    motionEndConsecutiveFrames: 8,
    motionCooldownSeconds: 15,
  },
} as const;

export type AnalysisPlanCode = keyof typeof CAMERA_ANALYSIS_PLANS;

export function normalizeAnalysisPlan(value: unknown): AnalysisPlanCode {
  const candidate = String(value ?? "standard");
  return candidate in CAMERA_ANALYSIS_PLANS
    ? (candidate as AnalysisPlanCode)
    : "standard";
}

/**
 * Customer-facing plan name. Technical codes (basic/standard/intensive) are
 * never shown to the customer; unknown codes get a neutral label.
 */
export function analysisPlanDisplayName(value: unknown): string {
  const code = typeof value === "string" ? value.trim().toLowerCase() : "";
  return code in CAMERA_ANALYSIS_PLANS
    ? CAMERA_ANALYSIS_PLANS[code as AnalysisPlanCode].label
    : "Personalizado";
}
