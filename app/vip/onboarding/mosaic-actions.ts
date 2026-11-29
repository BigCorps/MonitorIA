"use server";

import { createHash, randomBytes } from "node:crypto";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { getVipProjectForOrganization } from "@/src/vip/server";
import { getVipMosaicSetup } from "@/src/lib/vip-mosaic-setup";

export type MosaicSetupCode = { code?: string; message: string } | null;

export async function issueMosaicSetupCode(_previous: MosaicSetupCode): Promise<MosaicSetupCode> {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);
  if (!organization || !["owner", "admin"].includes(organization.role) ||
      process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED !== "true") {
    return { message: "O pareamento do Mosaico está indisponível para esta conta." };
  }
  const project = await getVipProjectForOrganization(organization.id);
  const setup = project && await getVipMosaicSetup(organization.id, project.id);
  if (!setup || !project || !["installing", "trial_running", "active"].includes(project.status)) {
    return { message: "A implantação do Mosaico não está autorizada." };
  }
  const db = createAdminClient();
  const { data: installed, error: lookupError } = await db.from("agents").select("id")
    .eq("organization_id", organization.id).eq("site_id", setup.siteId)
    .neq("status", "disabled").limit(1).maybeSingle();
  if (lookupError) return { message: "Não foi possível verificar a instalação." };
  if (installed) return { message: "O local já tem uma instalação. Continue a configuração no aplicativo." };
  const code = randomBytes(32).toString("base64url");
  const { error } = await db.from("vip_mosaic_pairing_codes").insert({
    code_hash: createHash("sha256").update(code).digest("hex"),
    organization_id: organization.id,
    site_id: setup.siteId,
    expires_at: new Date(Math.min(Date.now() + 15 * 60_000, Date.parse(setup.endsAt))).toISOString(),
  });
  return error ? { message: "Não foi possível gerar o código." }
    : { code, message: "Cole este código de uso único no aplicativo em até 15 minutos." };
}
