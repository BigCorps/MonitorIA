import type { NextRequest } from "next/server";
import { hashAgentToken } from "@/src/lib/agent-security";
import { verifyInstallationHttpRequest } from "@/src/lib/agent-proof-request";
import { createAdminClient } from "@/src/lib/supabase/admin";

export type AuthenticatedAgent = {
  id: string;
  organizationId: string;
  siteId: string;
  name: string;
  version: string;
  metadata: Record<string, unknown>;
};

export async function authenticateAgent(request: NextRequest): Promise<AuthenticatedAgent | null> {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return null;

  const token = authorization.slice(7).trim();
  if (!token) return null;

  let tokenHash: string;
  try {
    tokenHash = hashAgentToken(token);
  } catch {
    return null;
  }

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("agents")
    .select("id,organization_id,site_id,name,version,metadata")
    .eq("agent_token_hash", tokenHash)
    .neq("status", "disabled")
    .maybeSingle();

  if (error || !data) return null;

  // A política NÃO vem do cliente ou de metadata/version. Uma chave registrada
  // pelo serviço obriga prova criptográfica em todas as rotas, inclusive GET.
  // Legacy 1.0.3 permanece compatível enquanto não existir chave registrada.
  const { data: installation, error: installationError } = await supabase
    .from("agent_installation_keys")
    .select("key_id,public_key_pem")
    .eq("agent_id", data.id)
    .maybeSingle();
  if (installationError) return null; // schema ausente: fail closed, nunca bypass

  if (installation) {
    const allowed = await verifyInstallationHttpRequest(
      request,
      {
        agentId: String(data.id),
        keyId: String(installation.key_id),
        publicKeyPem: String(installation.public_key_pem),
      },
      async (agentId, nonce, timestampMs) => {
        const { error: nonceError } = await supabase
          .from("agent_installation_nonces")
          .insert({
            agent_id: agentId,
            nonce,
            timestamp_ms: timestampMs,
          });
        // UNIQUE(agent_id,nonce) torna a rejeição de replay atômica.
        return !nonceError;
      },
    );
    if (!allowed) return null;
  }

  const metadata = data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata)
    ? (data.metadata as Record<string, unknown>)
    : {};

  return {
    id: String(data.id),
    organizationId: String(data.organization_id),
    siteId: String(data.site_id),
    name: String(data.name),
    version: String(data.version ?? ""),
    metadata,
  };
}
