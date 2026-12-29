"use server";

import { createHash, randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { isInternalOperatorEmail, requireInternalOperator } from "@/src/lib/internal-operator";
import { consumeRateLimit } from "@/src/lib/rate-limit";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { createClient } from "@/src/lib/supabase/server";

const path = "/dashboard/admin/relatorios";
const unavailable = { error: "Não foi possível confirmar a operação. Atualize a lista antes de tentar novamente." };
const denied = { error: "Entre novamente na sua conta administrativa para continuar." };

async function verifiedActor() {
  const actor = await requireInternalOperator();
  const client = await createClient();
  // The authenticated RPC checks both MFA policy and the live auth.sessions row.
  const [context, current] = await Promise.all([
    client.rpc("current_dashboard_context", {}),
    client.auth.getUser(),
  ]);
  if (context.error || !context.data || current.error || current.data.user?.id !== actor.id ||
      !isInternalOperatorEmail(current.data.user.email)) return null;
  return actor.id;
}

export async function issueUploadCode() {
  const actorId = await verifiedActor();
  if (!actorId) return denied;
  try {
    const rate = await consumeRateLimit({
      scope: "pdv-upload-issue", subject: actorId, limit: 30, windowSeconds: 86400,
    });
    if (!rate.allowed) return { error: "Limite diário de códigos atingido. Tente novamente mais tarde." };

    const code = randomBytes(18).toString("base64url");
    const { data, error } = await createAdminClient().from("pdv_upload_grants")
      .insert({
        actor_id: actorId,
        code_hash: createHash("sha256").update(code).digest("hex"),
        expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      })
      .select("id,expires_at")
      .single();
    if (error || !data) return unavailable;
    revalidatePath(path);
    return { id: String(data.id), code, expiresAt: String(data.expires_at) };
  } catch {
    return unavailable;
  }
}

export async function revokeUploadGrant(id: string) {
  const actorId = await verifiedActor();
  if (!actorId) return denied;
  if (!z.string().uuid().safeParse(id).success) return { error: "Acesso inválido." };
  try {
    const rate = await consumeRateLimit({
      scope: "pdv-upload-revoke", subject: actorId, limit: 120, windowSeconds: 60,
    });
    if (!rate.allowed) return { error: "Aguarde um minuto para revogar outro acesso." };
    const now = new Date().toISOString();
    const { data, error } = await createAdminClient().from("pdv_upload_grants")
      .update({ revoked_at: now, code_hash: null, session_hash: null })
      .eq("actor_id", actorId)
      .eq("id", id)
      .is("revoked_at", null)
      .gt("expires_at", now)
      .select("id")
      .maybeSingle();
    if (error) return unavailable;
    revalidatePath(path);
    return data ? { revoked: true } : { error: "Este código ou acesso já está indisponível." };
  } catch {
    return unavailable;
  }
}
