import { androidConventionalEnabled, androidConventionalPathAllowed, androidPathAllowed, androidPilotEnabled, validAndroidAuthorization } from "@/src/lib/android-agent-policy";
import { readAgentInstallation } from "./agent-installation-read";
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
  platform: string;
  installationProved: boolean;
  metadata: Record<string, unknown>;
  androidMode?: "conventional" | "pdv";
  androidAuthorization?: { id: string; maximumCameras: number; cameraIds: string[]; expiresAt?: string };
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
    .select("id,organization_id,site_id,name,version,platform,metadata,android_private,android_conventional,installation:agent_installation_keys!agent_installation_keys_agent_id_fkey(agent_id,key_id,public_key_pem,installation_platform,android_authorization_id)")
    .eq("agent_token_hash", tokenHash)
    .neq("status", "disabled")
    .maybeSingle();

  if (error || !data) return null;

  // A política NÃO vem do cliente ou de metadata/version. Uma chave registrada
  // pelo serviço obriga prova criptográfica em todas as rotas, inclusive GET.
  // Legacy 1.0.3 permanece compatível enquanto não existir chave registrada.
  const installation = await readAgentInstallation(data, async () =>
    supabase.from("agent_installation_keys")
      .select("agent_id,key_id,public_key_pem,installation_platform,android_authorization_id")
      .eq("agent_id", data.id)
      .maybeSingle()
  );
  if (installation === undefined) return null;

  // Separate immutable agent marker prevents deletion of a key row from enabling legacy bearer auth.
  if (data.android_private === true && installation?.installation_platform !== "android") return null;
  if (installation?.installation_platform === "android" && data.android_private !== true) return null;
  const conventional = data.android_conventional === true;
  if ((installation?.installation_platform === "android-conventional") !== conventional) return null;
  const path = new URL(request.url).pathname;
  if (conventional && (!androidConventionalEnabled() || !androidConventionalPathAllowed(path))) return null;
  let androidAuthorization: AuthenticatedAgent["androidAuthorization"];
  // The marker is on a service-owned immutable key row, never agent telemetry.
  if (installation?.installation_platform === "android") {
    if (!androidPilotEnabled() || !androidPathAllowed(path)) return null;
    const { data: policy, error: policyError } = await supabase.from("android_agent_project_authorizations")
      .select("id,organization_id,site_id,enabled,expires_at,maximum_cameras,camera_ids,second_camera_validated_at")
      .eq("id", installation.android_authorization_id).maybeSingle();
    if (policyError || !policy || policy.organization_id !== data.organization_id || policy.site_id !== data.site_id || !validAndroidAuthorization(policy)) return null;
    const { data: scopedCameras, error: cameraScopeError } = await supabase.from("cameras").select("id")
      .in("id", policy.camera_ids).eq("organization_id", data.organization_id).eq("site_id", data.site_id);
    if (cameraScopeError || !scopedCameras || scopedCameras.length !== policy.camera_ids.length) return null;
    androidAuthorization = {
      id: String(policy.id), maximumCameras: Number(policy.maximum_cameras),
      cameraIds: policy.camera_ids as string[], expiresAt: String(policy.expires_at),
    };
  }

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
      androidAuthorization || conventional ? {maxBodyBytes:4*1024*1024,maxReadMs:10000} : {},
    );
    if (!allowed) return null;
  }

  const metadata = data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata)
    ? (data.metadata as Record<string, unknown>)
    : {};

  return {
    installationProved: Boolean(installation),
    platform: String(data.platform ?? ""),
    id: String(data.id),
    organizationId: String(data.organization_id),
    siteId: String(data.site_id),
    name: String(data.name),
    version: String(data.version ?? ""),
    metadata,
    ...(androidAuthorization ? { androidAuthorization, androidMode: "pdv" as const } : {}),
    ...(conventional ? { androidMode: "conventional" as const } : {}),
  };
}
