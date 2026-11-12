"use server";

import { generatePairingCode, hashPairingCode } from "@/src/lib/agent-security";
import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";

/**
 * Support pilot: a dedicated, empty Site for Emerson's posto1 camera.
 * Never issue a pairing code for the existing office Site: consuming such
 * a code would disable its active Agent and interrupt four other cameras.
 *
 * The real authenticated BigCorps operator is recorded in created_by.
 * We do not impersonate a Meeting organization member.
 */
export const MEETING_ORGANIZATION_ID = "a9916a63-3476-42c9-b2a0-082e8ef87e63";
export const EMERSON_VM_SITE_ID = "bd0ef729-cfd1-42a9-830c-c938c2c0f9a2";

export type SupportPairingState = {
  status: "idle" | "issued" | "error";
  code: string | null;
  expiresAt: string | null;
  message: string | null;
};

function failure(message: string): SupportPairingState {
  return { status: "error", code: null, expiresAt: null, message };
}

export async function issueEmersonVmPairingCode(
  _previous: SupportPairingState,
  _formData: FormData,
): Promise<SupportPairingState> {
  const operator = await requireInternalOperator();
  const db = createAdminClient();

  // Fail closed if the real Site or its ownership ever changes.
  const { data: site, error: siteError } = await db.from("sites")
    .select("id,organization_id,name")
    .eq("id", EMERSON_VM_SITE_ID)
    .eq("organization_id", MEETING_ORGANIZATION_ID)
    .eq("name", "Posto - VM Emerson")
    .maybeSingle();
  if (siteError || !site) return failure("Local de suporte não encontrado ou alterado.");

  // Pairing is allowed only BEFORE transferring the old camera.
  // Existing agents and cameras are never displaced by this operation.
  const [agents, cameras] = await Promise.all([
    db.from("agents").select("id").eq("site_id", site.id)
      .neq("status", "disabled").limit(1),
    db.from("cameras").select("id").eq("site_id", site.id).limit(1),
  ]);
  if (agents.error || cameras.error) return failure("Falha ao verificar a segurança do local.");
  if ((agents.data?.length ?? 0) !== 0 || (cameras.data?.length ?? 0) !== 0) {
    return failure("O local já possui um Agent ou câmera. Não foi gerado outro código.");
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + 15 * 60_000).toISOString();
  const code = generatePairingCode();

  // Revoke only unconsumed codes for the dedicated empty Site.
  const { error: revokeError } = await db.from("agent_pairing_codes")
    .update({ revoked_at: now.toISOString() })
    .eq("organization_id", MEETING_ORGANIZATION_ID)
    .eq("site_id", EMERSON_VM_SITE_ID)
    .is("used_at", null)
    .is("revoked_at", null)
    .gt("expires_at", now.toISOString());
  if (revokeError) return failure("Não foi possível invalidar códigos anteriores.");

  const { error: insertError } = await db.from("agent_pairing_codes").insert({
    organization_id: MEETING_ORGANIZATION_ID,
    site_id: EMERSON_VM_SITE_ID,
    camera_id: null,
    code_hash: hashPairingCode(code),
    created_by: operator.id,
    expires_at: expiresAt,
  });

  if (insertError) return failure("Não foi possível emitir um código de suporte.");

  return {
    status: "issued",
    code,
    expiresAt,
    message: "Código emitido por operador interno, válido por 15 minutos. Não compartilhe publicamente.",
  };
}
