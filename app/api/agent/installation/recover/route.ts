import { installationNonceClaim, unavailableAgentResponse } from "@/src/lib/agent-auth-availability";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { hashAgentToken } from "@/src/lib/agent-security";
import { installationKeyId } from "@/src/lib/agent-installation-proof";
import { verifyInstallationHttpRequest } from "@/src/lib/agent-proof-request";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RecoverySchema = z.object({
  priorKeyId: z.string().regex(/^[a-f0-9]{64}$/),
  keyId: z.string().regex(/^[a-f0-9]{64}$/),
  publicKeyPem: z.string().min(80).max(1024),
}).strict();

const noStore = { "Cache-Control": "no-store" };
function reject(error: string, status: number) {
  return NextResponse.json({ ok: false, error }, { status, headers: noStore });
}

/**
 * Narrow PoP exception: the OLD private key is lost and cannot sign.
 * Bearer alone NEVER rotates a key: requires OWNER/ADMIN short-lived
 * per-agent grant bound to the currently installed key AND signature
 * with the replacement private key. The DB RPC performs CAS atomically.
 *
 * Do not replace this with authenticateAgent() or weaken the shared auth:
 * it intentionally rejects bearers without current PoP.
 */
export async function POST(request: NextRequest) {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return reject("unauthorized", 401);
  const token = authorization.slice(7).trim();
  if (!token) return reject("unauthorized", 401);
  const declaredLength = request.headers.get("content-length");
  if (declaredLength && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > 4096))
    return reject("invalid_request", 413);

  let tokenHash: string;
  try {
    tokenHash = hashAgentToken(token);
  } catch {
    return unavailableAgentResponse();
  }
  const admin = createAdminClient();
  const { data: agent, error: agentError } = await admin.from("agents")
    .select("id")
    .eq("agent_token_hash", tokenHash)
    .neq("status", "disabled")
    .maybeSingle();
  if (agentError) return unavailableAgentResponse();
  if (!agent) return reject("unauthorized", 401);

  const signedRequest = request.clone();
  let input: z.infer<typeof RecoverySchema>;
  try {
    const body = await request.text();
    if (Buffer.byteLength(body, "utf8") > 4096) return reject("invalid_request", 413);
    input = RecoverySchema.parse(JSON.parse(body));
    if (input.keyId === input.priorKeyId || installationKeyId(input.publicKeyPem) !== input.keyId)
      throw new Error("invalid_key");
  } catch {
    return reject("invalid_installation_key", 400);
  }

  const { data: existing, error: existingError } = await admin
    .from("agent_installation_keys")
    .select("key_id,public_key_pem")
    .eq("agent_id", agent.id)
    .maybeSingle();
  if (existingError) return reject("recovery_unavailable", 503);
  if (!existing) return reject("no_registered_installation", 409);

  // This is safe when a response was lost after successful rotation.
  // It still requires a fresh, cryptographically valid proof of the key
  // that is now registered in the authoritative database.
  const alreadyRotated =
    existing.key_id === input.keyId &&
    existing.public_key_pem === input.publicKeyPem;
  if (!alreadyRotated &&
      process.env.AGENT_V104_INSTALLATION_RECOVERY_ENABLED !== "true")
    return reject("installation_recovery_paused", 503);

  if (!alreadyRotated) {
    if (existing.key_id !== input.priorKeyId) return reject("prior_key_mismatch", 409);
    const { data: grant, error: grantError } = await admin
      .from("agent_installation_recovery_grants")
      .select("agent_id")
      .eq("agent_id", agent.id)
      .eq("prior_key_id", input.priorKeyId)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (grantError) return reject("recovery_unavailable", 503);
    if (!grant) return reject("recovery_not_authorized", 403);
  }

  const claim = installationNonceClaim(admin);
  const verified = await verifyInstallationHttpRequest(
    signedRequest,
    { agentId: String(agent.id), keyId: input.keyId, publicKeyPem: input.publicKeyPem },
    claim.consume,
    { maxBodyBytes: 4096 },
  );
  if (claim.unavailable) return unavailableAgentResponse();
  if (!verified) return reject("invalid_recovery_proof", 401);
  if (alreadyRotated)
    return NextResponse.json({ ok: true, recovered: true }, { headers: noStore });

  const { data: rotated, error: rotationError } = await admin.rpc(
    "rotate_agent_installation_key",
    {
      p_agent_id: agent.id,
      p_prior_key_id: input.priorKeyId,
      p_new_key_id: input.keyId,
      p_new_public_key_pem: input.publicKeyPem,
    },
  );
  if (rotationError) return reject("recovery_unavailable", 503);
  if (rotated !== true) return reject("recovery_conflict", 409);
  return NextResponse.json({ ok: true, recovered: true }, {
    status: 201, headers: noStore,
  });
}
