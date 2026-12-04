"use server";

import { createVipMosaicPairingCode } from "@/src/lib/vip-mosaic-pairing-code";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getVipProjectForOrganization } from "@/src/vip/server";
import { getVipMosaicSetup } from "@/src/lib/vip-mosaic-setup";

import type { MosaicSetupCode } from "@/src/lib/vip-mosaic-onboarding-contract";

export async function issueMosaicSetupCode(_previous: MosaicSetupCode): Promise<MosaicSetupCode> {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization || !["owner", "admin"].includes(organization.role) ||
      process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED !== "true") {
    return { message: "O pareamento do Mosaico está indisponível para esta conta." };
  }
  const project = await getVipProjectForOrganization(organization.id);
  const setup = project && await getVipMosaicSetup(organization.id, project.id);
  if (!setup || !project || !(setup.managed ? ["installing", "calibrating", "ready_for_trial", "trial_running", "active"] : ["installing", "trial_running", "active"]).includes(project.status)) {
    return { message: "A implantação do Mosaico não está autorizada." };
  }
  const db = createAdminClient();
  const { data: installed, error: lookupError } = await db.from("agents").select("id")
    .eq("organization_id", organization.id).eq("site_id", setup.siteId)
    .neq("status", "disabled").limit(1).maybeSingle();
  if (lookupError) return { message: "Não foi possível verificar a instalação." };
  if (installed) return { message: "O local já tem uma instalação. Continue a configuração no aplicativo." };
  return createVipMosaicPairingCode(setup.endsAt, (codeHash, expiresAt) =>
    db.from("vip_mosaic_pairing_codes").insert({
      code_hash: codeHash, organization_id: organization.id, site_id: setup.siteId, expires_at: expiresAt,
    }));
}
