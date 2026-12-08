import { isAgentAllowedV104Enrollment } from "@/src/lib/agent-installation-rollout";
import { hasSyndataAssistedSetup } from "@/src/lib/syndata-pilot-setup";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateAgent } from "@/src/lib/agent-auth";
import { installationKeyId } from "@/src/lib/agent-installation-proof";
import { verifyInstallationHttpRequest } from "@/src/lib/agent-proof-request";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EnrollSchema = z.object({
  keyId: z.string().regex(/^[a-f0-9]{64}$/),
  publicKeyPem: z.string().min(80).max(1024),
}).strict();

/**
 * A primeira inscrição ainda depende do bearer obtido no pareamento legado.
 * A posse da chave é comprovada nesta mesma requisição e o banco torna a
 * vinculação imutável por agent_id; reset/troca exigem fluxo de reparo.
 *
 * Não fazer rollout sem avaliação do risco residual de bearer exfiltrado.
 */
export async function POST(request: NextRequest) {
  const agent = await authenticateAgent(request);
  if (!agent) return NextResponse.json(
    { ok: false, error: "unauthorized" },
    { status: 401, headers: { "Cache-Control": "no-store" } },
  );
  // The proof must see the original body: request.json() consumes its stream.
  // Clone while unread to preserve the exact signed bytes on first enrollment.
  const signedRequest = request.clone();
  let input: z.infer<typeof EnrollSchema>;
  try {
    input = EnrollSchema.parse(await request.json());
    if (installationKeyId(input.publicKeyPem) !== input.keyId)
      throw new Error("key_id_mismatch");
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_installation_key" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const admin = createAdminClient();
  const { data: existing, error: lookupError } = await admin
    .from("agent_installation_keys")
    .select("key_id,public_key_pem")
    .eq("agent_id", agent.id)
    .maybeSingle();
  if (lookupError) return NextResponse.json({ ok: false, error: "enrollment_unavailable" }, { status: 503 });
  if (existing) {
    return existing.key_id === input.keyId && existing.public_key_pem === input.publicKeyPem
      ? NextResponse.json({ ok: true, enrolled: true }, { headers: { "Cache-Control": "no-store" } })
      : NextResponse.json({ ok: false, error: "installation_already_bound" }, { status: 409 });
  }

  // Enabled only for a controlled 1.0.4 rollout. An old bearer token
  // alone does NOT authorize the first immutable public-key enrollment.
  // Existing installations keep their PoP requirement even if this switch
  // is later turned off: authenticateAgent() enforces that separately.
  // Explicit one-installation rollout for the assisted Bom Preço pilot.
  // The existing expiring grant and cryptographic proof below remain mandatory.
  const assistedPilot = process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED === "true"
    && agent.id === "f17b478f-5284-409c-b751-3a7899e256da"
    && agent.siteId === "11ea971f-c193-4a87-b3a7-bdcdef2e25d7"
    && agent.platform === "win32" && agent.version === "1.0.9"
    && await hasSyndataAssistedSetup(agent.organizationId);
  if (!assistedPilot && process.env.AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED !== "true") {
    return NextResponse.json(
      { ok: false, error: "installation_enrollment_paused" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!assistedPilot && !isAgentAllowedV104Enrollment(agent.id)) {
    return NextResponse.json(
      { ok: false, error: "installation_enrollment_not_authorized" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }
  const { data: grant, error: grantError } = await admin
    .from("agent_installation_enrollment_grants")
    .select("agent_id")
    .eq("agent_id", agent.id)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (grantError) {
    return NextResponse.json(
      { ok: false, error: "enrollment_authorization_unavailable" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!grant) {
    return NextResponse.json(
      { ok: false, error: "installation_enrollment_not_authorized" },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const verified = await verifyInstallationHttpRequest(
    signedRequest,
    { agentId: agent.id, keyId: input.keyId, publicKeyPem: input.publicKeyPem },
    async (agentId, nonce, timestampMs) => {
      const { error } = await admin.from("agent_installation_nonces").insert({
        agent_id: agentId,
        nonce,
        timestamp_ms: timestampMs,
      });
      return !error;
    },
    { maxBodyBytes: 4 * 1024 },
  );
  if (!verified) return NextResponse.json(
    { ok: false, error: "invalid_installation_proof" },
    { status: 401, headers: { "Cache-Control": "no-store" } },
  );

  const { error: writeError } = await admin
    .from("agent_installation_keys")
    .insert({
      agent_id: agent.id,
      key_id: input.keyId,
      public_key_pem: input.publicKeyPem,
    });
  if (writeError) return NextResponse.json(
    { ok: false, error: "installation_enrollment_conflict" },
    { status: writeError.code === "23505" ? 409 : 503 },
  );

  return NextResponse.json({ ok: true, enrolled: true }, {
    status: 201,
    headers: { "Cache-Control": "no-store" },
  });
}
