"use server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getPdvPilotAdminScope } from "@/src/pdv-legal/pilot-access";
import { isAuthorizedPdvTerminal } from "@/src/pdv-legal/authorized-terminals";

export type PdvCameraSaveState = { status: "idle" | "error" | "saved"; message: string };

export async function savePdvConferenceBinding(
  _previous: PdvCameraSaveState,
  form: FormData,
): Promise<PdvCameraSaveState> {
  const fail = (message: string): PdvCameraSaveState => ({ status: "error", message });
  if (process.env.PDV_LEGAL_PILOT_CONFIG_ENABLED !== "true")
    return fail("Configuração de conferência não liberada.");
  const scope = await getPdvPilotAdminScope();
  if (!scope || !process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID ||
      process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID !== scope.organizationId)
    return fail("Acesso indisponível para esta organização.");
  const cameraId = String(form.get("cameraId") ?? "");
  const branchCode = String(form.get("branchCode") ?? "").trim();
  const terminalId = String(form.get("terminalId") ?? "").trim().toUpperCase();
  const zoneId = String(form.get("zoneId") ?? "");
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(cameraId) || !uuid.test(zoneId) ||
      !/^[a-zA-Z0-9_-]{1,30}$/.test(branchCode) ||
      !/^[a-zA-Z0-9:_-]{1,60}$/.test(terminalId))
    return fail("Confira o caixa, a filial e a área selecionada.");
  if (!isAuthorizedPdvTerminal(process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,
      scope.organizationId, branchCode, terminalId))
    return fail("Filial e terminal precisam ser confirmados na conexão antes da associação.");
  const admin = createAdminClient();
  const [camera, connection, zone] = await Promise.all([
    admin.from("cameras").select("id").eq("organization_id", scope.organizationId).eq("id", cameraId).maybeSingle(),
    admin.from("pdv_legal_connections").select("id").eq("organization_id", scope.organizationId).eq("status", "paused").maybeSingle(),
    admin.from("camera_zones").select("id,camera_profile_id,zone_type").eq("organization_id", scope.organizationId).eq("id", zoneId).maybeSingle(),
  ]);
  if (camera.error || connection.error || zone.error || !camera.data || !connection.data || !zone.data)
    return fail("Não encontramos conexão, câmera ou zona válidas.");
  if (zone.data.zone_type !== "service")
    return fail("A conferência só pode usar uma área de serviço; zonas de exclusão não são caixas.");
  const { data: profile, error: profileError } = await admin.from("camera_profiles")
    .select("id").eq("id", String(zone.data.camera_profile_id))
    .eq("organization_id", scope.organizationId).eq("camera_id", cameraId)
    .eq("is_active", true).maybeSingle();
  if (profileError || !profile)
    return fail("Selecione uma zona do perfil ativo desta câmera.");
  const { error } = await admin.from("pdv_legal_camera_bindings").upsert({
    organization_id: scope.organizationId, camera_id: cameraId,
    branch_code: branchCode, terminal_id: terminalId, zone_id: zoneId,
    configured_by: scope.userId, status: "draft",
    updated_at: new Date().toISOString(),
  }, { onConflict: "organization_id,camera_id,zone_id" });
  if (error) return fail("Não foi possível salvar a configuração. Tente novamente.");
  return { status: "saved", message: "Terminal vinculado à zona. A importação fiscal e a conferência visual possuem ativações independentes." };
}
