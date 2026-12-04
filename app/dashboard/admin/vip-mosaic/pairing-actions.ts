"use server";

import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";

export type VipPairingState = { code: string; expiresAt: string } | { error: string } | null;

export async function issueVipMosaicPairingCode(_previous: VipPairingState, form: FormData): Promise<VipPairingState> {
  await requireInternalOperator();
  if (process.env.MONITORIA_VIP_MOSAIC_ADMIN_ENABLED !== "true" ||
      process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED !== "true") {
    return { error: "O pareamento do Mosaico está indisponível." };
  }
  const input = z.object({ site: z.string().uuid(), organization: z.string().uuid() }).safeParse({
    site: form.get("site"), organization: form.get("organization"),
  });
  if (!input.success) return { error: "Informe a organização e um local dedicado ao Mosaico." };
  const { site, organization } = input.data;
  const db = createAdminClient();
  const now = new Date().toISOString();
  const [location, pilot, policy, installation, standardCode, existingLink] = await Promise.all([
    db.from("sites").select("id").eq("id", site).eq("organization_id", organization).maybeSingle(),
    db.from("vip_mosaic_pilots").select("project_id,starts_at,ends_at,setup_site_id").eq("organization_id", organization)
      .eq("enabled", true).maybeSingle(),
    db.from("vip_mosaic_managed_policies").select("project_id,agent_id,state,window_end").eq("organization_id", organization).maybeSingle(),
    db.from("agents").select("id").eq("site_id", site).neq("status", "disabled").limit(1).maybeSingle(),
    db.from("agent_pairing_codes").select("site_id").eq("site_id", site).gt("expires_at", now)
      .is("used_at", null).is("revoked_at", null).limit(1).maybeSingle(),
    db.from("agent_cameras").select("camera_id,camera:cameras!inner(id)").eq("enabled", true)
      .eq("camera.site_id", site).eq("camera.organization_id", organization).limit(1).maybeSingle(),
  ]);
  if (location.error || pilot.error || policy.error || installation.error || standardCode.error || existingLink.error) {
    return { error: "Não foi possível conferir o local e o piloto." };
  }
  if (!location.data || !pilot.data || installation.data || standardCode.data || existingLink.data) {
    return { error: "Selecione um local dedicado, sem instalação, câmera vinculada ou código ativo, em uma organização com piloto autorizado." };
  }
  const managed = policy.data;
  const end = managed?.window_end ?? pilot.data.ends_at;
  const eligible = Date.parse(end) > Date.parse(now) && (managed
    ? managed.project_id === pilot.data.project_id && pilot.data.setup_site_id === site && !managed.agent_id && managed.state !== "ended"
    : Date.parse(pilot.data.starts_at) <= Date.parse(now));
  if (!eligible) return { error: "O pareamento está fora do período autorizado." };
  const { data: project, error: projectError } = await db.from("vip_projects").select("id")
    .eq("id", pilot.data.project_id).eq("organization_id", organization)
    .in("status", managed ? ["installing", "calibrating", "ready_for_trial", "trial_running", "active"] : pilot.data.setup_site_id === site ? ["installing", "trial_running", "active"] : ["trial_running", "active"])
    .maybeSingle();
  if (projectError || !project) return { error: "O projeto VIP precisa estar ativo ou em teste." };

  const expiresAt = new Date(Math.min(Date.now() + 15 * 60_000, Date.parse(end))).toISOString();
  const code = randomBytes(32).toString("base64url");
  // The redemption RPC rechecks the scope and active installations while
  // holding the site lock. Issuance alone changes no existing installation.
  const { error } = await db.from("vip_mosaic_pairing_codes").insert({
    code_hash: createHash("sha256").update(code).digest("hex"),
    organization_id: organization, site_id: site, expires_at: expiresAt,
  });
  return error ? { error: "Não foi possível emitir o código de pareamento." } : { code, expiresAt };
}

export async function revokeVipMosaicPairingCode(_previous: string | null, form: FormData): Promise<string> {
  await requireInternalOperator();
  if (process.env.MONITORIA_VIP_MOSAIC_ADMIN_ENABLED !== "true" ||
      process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED !== "true") {
    return "O pareamento do Mosaico está indisponível.";
  }
  const input = z.object({
    organization: z.string().uuid(),
    code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }).safeParse({ organization: form.get("organization"), code: form.get("code") });
  if (!input.success) return "Selecione a organização e informe um código válido.";
  const { organization, code } = input.data;
  const { data, error } = await createAdminClient().from("vip_mosaic_pairing_codes").delete()
    .eq("organization_id", organization).eq("code_hash", createHash("sha256").update(code).digest("hex"))
    .is("redeemed_agent_id", null).select("site_id").maybeSingle();
  if (error) return "Não foi possível revogar o código.";
  return data ? "Código revogado." : "Nenhum código disponível para revogação nesta organização.";
}
