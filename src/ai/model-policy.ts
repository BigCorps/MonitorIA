export type MonitoriaAiTrack = "standard" | "vip";

export const STANDARD_OPENAI_MODEL = "gpt-6-luna";
export const VIP_OPENAI_MODEL = "gpt-6-luna";
export const VIP_LING_MODEL = "inclusionAI/Ling-3.0-flash-VL";
/** Visual jobs from authorized third-party integrations; does not affect ordinary camera analysis. */
export const INTEGRATION_OPENAI_VISION_MODEL = "gpt-6-luna" as const;

/** Image-only pilot. Text/Pesquisa IA continues using configuredMonitoriaModel. */
export function configuredMonitoriaVisionModel(
  track: MonitoriaAiTrack,
  legacyCandidate?: string | null,
) {
  if (track === "vip" && process.env.MONITORIA_VIP_VISION_MODEL?.trim() === VIP_LING_MODEL) {
    return VIP_LING_MODEL;
  }
  return configuredMonitoriaModel(track, legacyCandidate);
}

function supportedModel(value: string) {
  return (
    value === "gpt-6-luna" ||
    value.startsWith("gpt-6-luna-")
  );
}

export function normalizeMonitoriaModel(
  value: string | null | undefined,
  fallback = STANDARD_OPENAI_MODEL,
) {
  const candidate = value?.trim();
  return candidate && supportedModel(candidate) ? candidate : supportedModel(fallback) ? fallback : STANDARD_OPENAI_MODEL;
}

/** Standard e VIP compartilham Luna; somente o vínculo com Projeto VIP permite Ling. */
export function configuredMonitoriaModel(
  track: MonitoriaAiTrack,
  legacyCandidate?: string | null,
) {
  if (track === "vip") {
    return normalizeMonitoriaModel(process.env.MONITORIA_VIP_OPENAI_MODEL, VIP_OPENAI_MODEL);
  }
  return normalizeMonitoriaModel(
    process.env.MONITORIA_STANDARD_OPENAI_MODEL ?? legacyCandidate,
    STANDARD_OPENAI_MODEL,
  );
}

/** Reasoning conservador para visão estruturada, inclusive recuperação VIP. */
export function visionReasoningEffortForModel(
  _model: string,
): "low" {
  return "low";
}

/**
 * Projeto VIP, e não o plano Detalhado isoladamente, decide o track.
 * Assim um cliente padrão no plano Detalhado continua no modelo padrão.
 */
export async function resolveOrganizationAiTrack(
  supabase: any,
  organizationId: string,
): Promise<MonitoriaAiTrack> {
  const { data, error } = await supabase
    .from("vip_projects")
    .select("id")
    .eq("organization_id", organizationId)
    .neq("status", "cancelled")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    console.error("Falha ao resolver track de IA VIP:", error.message);
    return "standard";
  }

  return data ? "vip" : "standard";
}
