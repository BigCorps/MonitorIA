"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createClient } from "@/src/lib/supabase/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getVipMosaicSetup } from "@/src/lib/vip-mosaic-setup";
import { isVipMosaicOperationalReady } from "@/src/lib/vip-mosaic-operational-settings";
import { getVipProjectForOrganization } from "@/src/vip/server";
import { refreshVipOnboarding } from "@/src/vip/onboarding-server";

function vipRedirect(kind: "message" | "error", message: string): never {
  redirect(`/vip/onboarding?${kind}=${encodeURIComponent(message)}`);
}

function friendlyError(message: string) {
  const normalized = message.toLowerCase();
  if (normalized.includes("sales_trial_camera_limit")) return "Selecione no máximo seis câmeras para o piloto VIP.";
  if (normalized.includes("sales_trial_camera_required")) return "Selecione pelo menos uma câmera para continuar.";
  if (normalized.includes("camera_trial_already_used")) return "Uma das câmeras já participou de outro teste gratuito.";
  if (normalized.includes("agent_trial_already_used")) return "Um dos computadores selecionados já participou de outro teste gratuito.";
  if (normalized.includes("trial_selection_locked")) return "A seleção de câmeras foi bloqueada porque o teste já começou.";
  if (normalized.includes("trial_camera_not_ready")) return "Ainda existe uma pendência nas câmeras selecionadas. Resolva o item indicado e verifique novamente.";
  if (normalized.includes("email_confirmation_required")) return "Confirme seu e-mail antes de iniciar os 60 minutos.";
  if (normalized.includes("trial_cannot_be_started")) return "Este piloto não está em um estado que permita iniciar o relógio.";
  return "Não foi possível atualizar a implantação VIP. Tente novamente.";
}

async function context() {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization) redirect("/onboarding");

  const project = await getVipProjectForOrganization(organization.id);
  if (!project) redirect("/vip/access");

  if (!["owner", "admin"].includes(organization.role)) {
    vipRedirect("error", "Somente proprietários e administradores podem alterar o piloto VIP.");
  }
  return { organization, project };
}

function refreshPaths() {
  revalidatePath("/vip/onboarding");
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/trial/sales");
  revalidatePath("/dashboard/cameras");
}

export async function prepareVipTrialAction(formData: FormData) {
  const { organization, project } = await context();
  const cameraIds = [...new Set(
    formData.getAll("camera_id").map((value) => String(value)).filter(Boolean),
  )];

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("prepare_sales_monitoria_trial", {
    p_organization_id: organization.id,
    p_camera_ids: cameraIds,
  });

  if (error) {
    console.error("Falha ao preparar piloto VIP:", error.message);
    vipRedirect("error", friendlyError(error.message));
  }

  await refreshVipOnboarding(project.id, true);
  refreshPaths();

  const result = data && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : {};

  vipRedirect(
    "message",
    result.ready === true
      ? "Todas as câmeras selecionadas estão prontas. O relógio ainda não começou."
      : "Seleção salva. Resolva as pendências indicadas abaixo antes de iniciar o piloto.",
  );
}

export async function refreshVipTrialAction() {
  const { organization, project } = await context();
  const supabase = await createClient();

  const { data, error } = await supabase.rpc("refresh_sales_monitoria_trial", {
    p_organization_id: organization.id,
  });

  if (error) {
    console.error("Falha ao atualizar readiness VIP:", error.message);
    vipRedirect("error", friendlyError(error.message));
  }

  await refreshVipOnboarding(project.id, true);
  refreshPaths();

  const result = data && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : {};

  vipRedirect(
    "message",
    result.ready === true
      ? "Tudo pronto. Os 60 minutos continuam parados até sua confirmação."
      : "Prontidão atualizada. Veja abaixo exatamente o que falta em cada câmera.",
  );
}


export async function startVipTrialAction() {
  const { organization, project } = await context();
  const supabase = await createClient();

  const { data, error } = await supabase.rpc("start_sales_monitoria_trial", {
    p_organization_id: organization.id,
  });

  if (error) {
    console.error("Falha ao iniciar piloto VIP:", error.message);
    vipRedirect("error", friendlyError(error.message));
  }

  const result = data && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : {};

  if (result.success !== true) {
    vipRedirect("error", "O piloto VIP não foi iniciado.");
  }

  await refreshVipOnboarding(project.id, true);
  refreshPaths();

  vipRedirect(
    "message",
    result.duplicate === true
      ? "O piloto VIP já estava em andamento. O mesmo relógio foi mantido."
      : "Piloto VIP iniciado. Os 60 minutos começaram agora para cliente e vendedor.",
  );
}

export async function startVipMosaicTrialAction(formData: FormData) {
  const { organization, project } = await context();
  const groupId = formData.get("group_id");
  if (typeof groupId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(groupId)
      || formData.get("capture_confirmed") !== "on") {
    vipRedirect("error", "Confirme a prévia atual dos quadros no aplicativo antes de iniciar o teste.");
  }
  const setup = await getVipMosaicSetup(organization.id, project.id);
  if (!setup) vipRedirect("error", "A autorização deste piloto expirou.");
  const db = createAdminClient();
  const { data: group } = await db.from("vip_mosaic_groups").select("agent_id")
    .eq("id", groupId).eq("organization_id", organization.id).eq("active", true).maybeSingle();
  if (!group || !await isVipMosaicOperationalReady(db, String(group.agent_id), { legacyTrial: true })) {
    vipRedirect("error", "A análise e a publicação de evidências ainda não estão disponíveis para esta instalação.");
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("start_vip_mosaic_trial", {
    p_organization_id: organization.id, p_group_id: groupId, p_capture_confirmed: true,
  });
  if (error || data?.success !== true) {
    vipRedirect("error", friendlyError(error?.message ?? ""));
  }
  refreshPaths();
  vipRedirect("message", "Teste em andamento. No aplicativo, confirme o mosaico fixo e clique em Iniciar monitoramento.");
}
