"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { newProtectPairingCode, protectCredentialHash, protectInstallationEnabled } from "@/src/protect/installation";
import { z } from "zod";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { consumeRateLimit } from "@/src/lib/rate-limit";
import { protectPixAllowed } from "@/src/protect/payments";
import { protectAccount } from "../commercial";
import { protectAlertChannels, protectAlertAllowed, protectReadyChannels } from "@/src/protect/alerts";

const plan = z.enum(["monthly", "annual"]);
const siteId = z.string().uuid();
const name = z.string().trim().min(1).max(160);

export async function startProtectCameraSetup() {
  const account = await protectAccount();
  if (!account.canManage) redirect("/protect/central?notice=permission");
  const { data, error } = await account.supabase.rpc("protect_start_camera_setup", { p_org: account.organizationId });
  if (error || data !== true) redirect("/protect/central?notice=camera_setup_unavailable");
  redirect("/dashboard/installer");
}

export async function createProtectSite(form: FormData) {
  const account = await protectAccount();
  if (!account.canManage) redirect("/protect/central?notice=permission");
  if (form.get("organization_id") !== account.organizationId) redirect("/protect/central?notice=organization_changed");
  const parsed = name.safeParse(form.get("name"));
  if (!parsed.success) redirect("/protect/central?notice=site_name");

  // Keep the existing sites table and its authorization policies as source of truth.
  const { error } = await account.supabase.from("sites").insert({
    organization_id: account.organizationId,
    name: parsed.data,
  });
  redirect(error ? "/protect/central?notice=site_failed" : "/protect/central?notice=site_created");
}

export async function createProtectOrder(form: FormData) {
  const account = await protectAccount();
  if (!account.canManage) redirect("/protect/central?notice=permission");
  if (form.get("organization_id") !== account.organizationId) redirect("/protect/central?notice=organization_changed");
  const request = siteId.safeParse(form.get("request_id"));
  if (!request.success) redirect("/protect/central?step=activation&notice=selection");

  const sites: { site_id: string; plan: z.infer<typeof plan> }[] = [];
  for (const [key, value] of form) {
    if (!key.startsWith("plan:") || value === "") continue;
    const id = siteId.safeParse(key.slice(5));
    const choice = plan.safeParse(value);
    if (!id.success || !choice.success || sites.length >= 200) redirect("/protect/central?step=activation&notice=selection");
    sites.push({ site_id: id.data, plan: choice.data });
  }
  if (sites.length === 0) redirect("/protect/central?step=activation&notice=selection");

  // Existing subscriptions can be renewed even while a replacement computer is being configured.
  const db = createAdminClient();
  const selected = sites.map(site => site.site_id);
  const [subscriptions, installations] = await Promise.all([
    account.supabase.from("protect_subscriptions").select("site_id").eq("organization_id", account.organizationId).in("site_id", selected),
    db.from("protect_installations").select("id,site_id").eq("organization_id", account.organizationId).in("site_id", selected).is("revoked_at", null),
  ]);
  if (subscriptions.error || installations.error) redirect("/protect/central?step=activation&notice=order_failed");
  const previouslySubscribed = new Set(subscriptions.data.map(row => row.site_id));
  const installationBySite = new Map(installations.data.map(row => [row.site_id, row.id]));
  const newSites = selected.filter(id => !previouslySubscribed.has(id));
  if (newSites.some(id => !installationBySite.has(id))) redirect("/protect/central?step=activation&notice=equipment_required");
  if (newSites.length) {
    const { data, error } = await account.supabase.from("protect_devices").select("site_id,installation_id")
      .eq("organization_id", account.organizationId).in("site_id", newSites).is("removed_at", null);
    if (error) redirect("/protect/central?step=activation&notice=order_failed");
    const confirmedSites = new Set(data.filter(device => installationBySite.get(device.site_id) === device.installation_id)
      .map(device => device.site_id));
    if (newSites.some(id => !confirmedSites.has(id))) redirect("/protect/central?step=activation&notice=equipment_required");
  }

  // The database rechecks membership and ownership, and computes amounts.
  const { data, error } = await db.rpc("protect_create_order", {
    p_actor: account.userId,
    p_org: account.organizationId,
    p_request_id: request.data,
    p_sites: sites,
  });
  const order = siteId.safeParse(data);
  if (error || !order.success) redirect("/protect/central?step=activation&notice=order_failed");
  redirect("/protect/central?order=" + order.data);
}

export async function manageProtectPix(form: FormData) {
  const account = await protectAccount();
  if (!account.canManage) redirect("/protect/central?notice=permission");
  if (form.get("organization_id") !== account.organizationId) redirect("/protect/central?notice=organization_changed");
  const order = siteId.safeParse(form.get("order_id"));
  const action = z.enum(["create", "check"]).safeParse(form.get("action"));
  if (!order.success || !action.success) redirect("/protect/central?notice=selection");
  const destination = "/protect/central?order=" + order.data;
  if (!protectPixAllowed(account.organizationId)) redirect(destination + "&notice=pix_disabled");

  const allowance = await consumeRateLimit({
    scope: "protect-pix", subject: account.organizationId + ":" + account.userId, limit: 12, windowSeconds: 60,
  }).catch(() => null);
  if (!allowance?.allowed) redirect(destination + "&notice=pix_wait");

  const db = createAdminClient();
  if (action.data === "create") {
    const { data: existing, error } = await db.from("protect_orders").select("purpose")
      .eq("id", order.data).eq("organization_id", account.organizationId).maybeSingle();
    if (error || !existing || (existing.purpose === "credits" &&
        (!protectAlertAllowed(account.organizationId) || !protectReadyChannels().some(channel => channel !== "push")))) {
      redirect(destination + "&notice=pix_unavailable");
    }
  }
  const { data, error } = await db.functions.invoke("monitoria-protect-pix", {
    body: { order: order.data, organization: account.organizationId, actor: account.userId, action: action.data },
  });
  const outcome = z.enum(["paid", "not_started", "pending", "preparing", "review", "expired", "already_open", "checking", "unavailable", "closed_unpaid", "equipment_required"]).safeParse(data?.status);
  if (outcome.success && outcome.data === "equipment_required") redirect(destination + "&notice=equipment_required");
  if (!error && outcome.success && outcome.data === "paid") redirect("/dashboard/protect?tab=overview&notice=pix_paid&order=" + order.data);
  redirect(destination + "&notice=" + (!error && outcome.success ? "pix_" + outcome.data : "pix_unavailable"));
}

export async function manageProtectPairing(
  _previous: { message?: string; code?: string; expiresAt?: string; siteId?: string },
  form: FormData,
): Promise<{ message?: string; code?: string; expiresAt?: string; siteId?: string }> {
  if (!protectInstallationEnabled()) return { message: "O pareamento está indisponível neste ambiente." };
  const account = await protectAccount();
  if (!account.canManage) return { message: "Peça a um administrador para gerenciar a instalação." };
  if (form.get("organization_id") !== account.organizationId) {
    return { message: "A organização ativa mudou. Atualize a página e selecione novamente." };
  }
  const site = siteId.safeParse(form.get("site_id"));
  const operation = z.enum(["issue", "revoke"]).safeParse(form.get("operation"));
  if (!site.success || !operation.success) return { message: "Selecione um estabelecimento." };

  const allowance = await consumeRateLimit({
    scope: "protect-pairing-management", subject: account.organizationId + ":" + account.userId,
    limit: 12, windowSeconds: 60,
  }).catch(() => null);
  if (!allowance?.allowed) return { message: "Aguarde um minuto antes de tentar novamente." };
  const db = createAdminClient();
  const identity = { p_org: account.organizationId, p_site: site.data, p_actor: account.userId };
  if (operation.data === "revoke") {
    const { data, error } = await db.rpc("protect_revoke_installation", identity);
    if (error) return { message: "Não foi possível desvincular a instalação. Confira o estabelecimento." };
    revalidatePath("/protect/central");
    return { message: data ? "Instalação Protect desvinculada." : "Códigos anteriores invalidados." };
  }

  const code = newProtectPairingCode();
  const { data, error } = await db.rpc("protect_issue_pairing_code", {
    ...identity, p_hash: protectCredentialHash("pair", code),
  });
  if (error?.message === "protect_installation_already_linked") {
    return { message: "Este estabelecimento já tem uma instalação Protect. Desvincule-a para conectar outro computador." };
  }
  if (error || typeof data !== "string") {
    return { message: "Não foi possível gerar o código. Confira o estabelecimento e tente novamente." };
  }
  return { code, expiresAt: data, siteId: site.data };
}

export async function updateProtectDevice(_previous: { message?: string; ok?: boolean }, form: FormData): Promise<{ message?: string; ok?: boolean }> {
  const account = await protectAccount();
  if (!protectInstallationEnabled() || !account.canManage ||
      form.get("organization_id") !== account.organizationId) return { ok: false, message: "Você não tem permissão para alterar este aparelho." };
  const site = siteId.safeParse(form.get("site_id"));
  const device = siteId.safeParse(form.get("device_id"));
  const operation = z.enum(["rename", "pause_hour", "pause_day", "resume"]).safeParse(form.get("operation"));
  const deviceName = z.string().trim().min(1).max(80).safeParse(form.get("device_name"));
  if (!site.success || !device.success || !operation.success ||
      (operation.data === "rename" && !deviceName.success)) return { ok: false, message: "Confira o nome e o aparelho selecionado." };

  const { data, error } = await createAdminClient().rpc("protect_edit_device", {
    p_org: account.organizationId, p_site: site.data, p_device: device.data, p_actor: account.userId,
    p_name: operation.data === "rename" ? deviceName.data : null,
    p_pause_minutes: { rename: null, pause_hour: 60, pause_day: 1440, resume: 0 }[operation.data],
  });
  if (error || data !== true) return { ok: false, message: "Não foi possível alterar o aparelho." };
  revalidatePath("/dashboard/protect");
  return { ok: true, message: "Alteração salva. O computador confirma em seguida." };
}

export async function manageProtectNotification(form: FormData) {
  const account = await protectAccount();
  const site = siteId.safeParse(form.get("site_id"));
  const channel = protectAlertChannels.safeParse(form.get("channel"));
  const operation = z.enum(["enable", "disable", "test"]).safeParse(form.get("operation"));
  if (!protectInstallationEnabled() || form.get("organization_id") !== account.organizationId ||
      !site.success || !channel.success || !operation.success) redirect("/protect/central?notice=alerts_invalid#avisos-protect");
  const back = (notice: string) => "/protect/central?notice=alerts_" + notice + "&site=" + site.data +
    (form.get("onboarding") === "1" ? "&step=alerts" : "") + "#avisos-protect";
  if (operation.data === "enable" && (!protectAlertAllowed(account.organizationId) ||
      !protectReadyChannels().includes(channel.data))) redirect(back("unavailable"));
  const db = createAdminClient();
  const identity = { p_org: account.organizationId, p_site: site.data, p_user: account.userId, p_channel: channel.data };
  if (operation.data === "test") {
    if (!protectAlertAllowed(account.organizationId) || !protectReadyChannels().includes(channel.data)) redirect(back("unavailable"));
    const { data, error } = await db.rpc("protect_queue_test", identity);
    const result = z.enum(["queued", "rate_limited", "unavailable", "consent_required"]).safeParse(data);
    redirect(back(!error && result.success ? (result.data === "rate_limited" ? "rate_limited_" + channel.data : result.data) : "unavailable"));
  }
  const { data, error } = await db.rpc("protect_save_notification", { ...identity, p_enabled: operation.data === "enable" });
  redirect(back(!error && data === true ? "saved" : "consent_required"));
}

export async function buyProtectNotificationCredits(form: FormData) {
  const account = await protectAccount();
  if (!protectInstallationEnabled() || !account.canManage ||
      form.get("organization_id") !== account.organizationId) redirect("/protect/central?notice=permission");
  const site = siteId.safeParse(form.get("site_id"));
  const request = siteId.safeParse(form.get("request_id"));
  const pack = z.enum(["assistant_pack_100", "assistant_pack_500", "assistant_pack_2000"]).safeParse(form.get("pack"));
  if (!site.success || !request.success || !pack.success) redirect("/protect/central?notice=alerts_invalid#avisos-protect");
  if (!protectAlertAllowed(account.organizationId) || !protectReadyChannels().some(channel => channel !== "push")) {
    redirect("/protect/central?notice=alerts_unavailable#avisos-protect");
  }
  const { data, error } = await createAdminClient().rpc("protect_buy_credits", {
    p_org: account.organizationId, p_site: site.data, p_actor: account.userId, p_request: request.data, p_code: pack.data,
  });
  const order = siteId.safeParse(data);
  redirect(!error && order.success ? "/protect/central?order=" + order.data : "/protect/central?notice=alerts_purchase_failed#avisos-protect");
}
