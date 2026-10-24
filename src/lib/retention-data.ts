import { createClient } from "@/src/lib/supabase/server";

export type CameraRetentionUsage = {
  cameraId: string;
  cameraName: string;
  sourceKind: "live_camera" | "local_recording";
  timezone: string;
  accessSource: string;
  planCode: string;
  metadataRetentionDays: number;
  longTermKeyframes: number;
  temporaryFrameDays: number;
  clipEnabled: boolean;
  clipRetentionDays: number | null;
  retainedEvents: number;
  longTermAssets: number;
  temporaryAssets: number;
  clipAssets: number;
  longTermBytes: number;
  temporaryBytes: number;
  clipBytes: number;
  totalBytes: number;
  nextTemporaryExpiry: string | null;
  oldestRetainedAt: string | null;
  newestRetainedAt: string | null;
};

function numberValue(value: unknown) {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
}

function relationOne<T>(value: T | T[] | null | undefined): T | null {
  return Array.isArray(value) ? value[0] ?? null : value ?? null;
}

export async function getOrganizationRetentionUsage(
  organizationId: string,
): Promise<CameraRetentionUsage[]> {
  const supabase = await createClient();

  const [usageResult, cameraResult] = await Promise.all([
    supabase.rpc("dashboard_storage_usage", { p_organization_id: organizationId }),
    supabase
      .from("cameras")
      .select("id,source_kind,site:sites(timezone)")
      .eq("organization_id", organizationId),
  ]);

  if (usageResult.error) {
    console.error("Falha ao carregar retenção:", usageResult.error.message);
    throw new Error("storage_usage_unavailable");
  }

  if (cameraResult.error) {
    console.error(
      "Falha ao carregar fuso horário das câmeras:",
      cameraResult.error.message,
    );
    throw new Error("storage_usage_unavailable");
  }

  const timezoneByCamera = new Map<string, string>();
  const sourceKindByCamera = new Map<
    string,
    "live_camera" | "local_recording"
  >();

  for (const row of cameraResult.data ?? []) {
    const site = relationOne<{ timezone?: string }>((row as any).site);
    const cameraId = String((row as any).id);
    timezoneByCamera.set(
      cameraId,
      String(site?.timezone ?? "America/Sao_Paulo"),
    );
    sourceKindByCamera.set(
      cameraId,
      (row as any).source_kind === "local_recording"
        ? "local_recording"
        : "live_camera",
    );
  }

  if (!Array.isArray(usageResult.data)) throw new Error("storage_usage_unavailable");

  return usageResult.data.map((row: any) => ({
    cameraId: String(row.camera_id),
    cameraName: String(row.camera_name),
    sourceKind:
      sourceKindByCamera.get(String(row.camera_id)) ??
      "live_camera",
    timezone:
      timezoneByCamera.get(String(row.camera_id)) ?? "America/Sao_Paulo",
    accessSource: String(row.access_source ?? "blocked"),
    planCode: String(row.plan_code ?? "basic"),
    metadataRetentionDays: numberValue(row.metadata_retention_days),
    longTermKeyframes: numberValue(row.long_term_keyframes),
    temporaryFrameDays: numberValue(row.temporary_frame_days),
    clipEnabled: Boolean(row.clip_enabled),
    clipRetentionDays:
      row.clip_retention_days === null
        ? null
        : numberValue(row.clip_retention_days),
    retainedEvents: numberValue(row.retained_events),
    longTermAssets: numberValue(row.long_term_assets),
    temporaryAssets: numberValue(row.temporary_assets),
    clipAssets: numberValue(row.clip_assets),
    longTermBytes: numberValue(row.long_term_bytes),
    temporaryBytes: numberValue(row.temporary_bytes),
    clipBytes: numberValue(row.clip_bytes),
    totalBytes: numberValue(row.total_bytes),
    nextTemporaryExpiry: row.next_temporary_expiry
      ? String(row.next_temporary_expiry)
      : null,
    oldestRetainedAt: row.oldest_retained_at
      ? String(row.oldest_retained_at)
      : null,
    newestRetainedAt: row.newest_retained_at
      ? String(row.newest_retained_at)
      : null,
  }));
}

export function formatStorageBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";

  const units = ["B", "KB", "MB", "GB", "TB"];
  const unitIndex = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  const value = bytes / 1024 ** unitIndex;

  return `${new Intl.NumberFormat("pt-BR", {
    maximumFractionDigits: value >= 100 ? 0 : value >= 10 ? 1 : 2,
  }).format(value)} ${units[unitIndex]}`;
}

export function retentionPlanLabel(planCode: string) {
  if (planCode === "basic") return "Econômico";
  if (planCode === "standard") return "Equilibrado";
  if (planCode === "intensive") return "Detalhado";
  return "Sem plano";
}
