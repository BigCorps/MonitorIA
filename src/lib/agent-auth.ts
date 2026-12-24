import { AgentAuthUnavailable, authLookup, installationNonceClaim } from "@/src/lib/agent-auth-availability";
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
  clipClaimIdle?: true;
  androidMode?: "conventional" | "pdv";
  androidAuthorization?: { id: string; maximumCameras: number; cameraIds: string[]; expiresAt?: string };
};

const identityFields = "id,organization_id,site_id,name,version,platform";
const installationFields = "android_private,android_conventional,installation:agent_installation_keys!agent_installation_keys_agent_id_fkey(agent_id,key_id,public_key_pem,installation_platform,android_authorization_id)";

async function readAgent(
  db: ReturnType<typeof createAdminClient>, tokenHash: string, checkClips: boolean,
) {
  const lookup = <Fields extends string>(fields: Fields) => db.from("agents").select(fields)
    .eq("agent_token_hash", tokenHash).neq("status", "disabled");
  if (checkClips) {
    // Left embed: an empty child result must never turn a valid token into a 401.
    // Keep all uploads (including expired leases), exhausted retries and
    // undated requests for the canonical claim RPC. Ignore only retries
    // scheduled over a minute ahead, allowing for clock and request drift.
    // No cache. Even a delayed queue is checked again on every poll.
    const horizon = new Date(Date.now() + 60_000).toISOString();
    const result = await lookup(`${identityFields},${installationFields},clip_queue:clip_generation_requests!clip_generation_requests_agent_id_fkey(status)`)
      .in("clip_queue.status", ["pending", "uploading"])
      .or(`status.eq.uploading,attempt_count.gte.20,next_attempt_at.is.null,next_attempt_at.lte.${horizon}`,
        { referencedTable: "clip_queue" })
      .limit(1, { referencedTable: "clip_queue" })
      .maybeSingle();
    // During a schema cache refresh fall back to the original query and RPC.
    // Never retry outages or convert an error into a missing identity.
    if (!result.error || !["PGRST100", "PGRST108", "PGRST200", "PGRST201", "PGRST204", "PGRST205", "42P01", "42703"].includes(result.error.code)) {
      return result;
    }
  }
  return lookup(`${identityFields},metadata,${installationFields}`).maybeSingle();
}

export async function authenticateAgent(request: NextRequest): Promise<AuthenticatedAgent | null> {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return null;

  const token = authorization.slice(7).trim();
  if (!token) return null;

  let tokenHash: string;
  try {
    tokenHash = hashAgentToken(token);
  } catch {
    throw new AgentAuthUnavailable();
  }

  const supabase = createAdminClient();
  const path = new URL(request.url).pathname;
  const checkClips = request.method === "GET" && path === "/api/agent/v2/clips/pending";
  const { data } = await authLookup(readAgent(supabase, tokenHash, checkClips));

  if (!data) return null;

  // A política NÃO vem do cliente ou de metadata/version. Uma chave registrada
  // pelo serviço obriga prova criptográfica em todas as rotas, inclusive GET.
  // Legacy 1.0.3 permanece compatível enquanto não existir chave registrada.
  const installation = await readAgentInstallation(data, async () =>
    authLookup(supabase.from("agent_installation_keys")
      .select("agent_id,key_id,public_key_pem,installation_platform,android_authorization_id")
      .eq("agent_id", data.id)
      .maybeSingle())
  );
  if (installation === undefined) return null;

  // Separate immutable agent marker prevents deletion of a key row from enabling legacy bearer auth.
  if (data.android_private === true && installation?.installation_platform !== "android") return null;
  if (installation?.installation_platform === "android" && data.android_private !== true) return null;
  const conventional = data.android_conventional === true;
  if ((installation?.installation_platform === "android-conventional") !== conventional) return null;
  if (conventional && (!androidConventionalEnabled() || !androidConventionalPathAllowed(path))) return null;
  let androidAuthorization: AuthenticatedAgent["androidAuthorization"];
  // The marker is on a service-owned immutable key row, never agent telemetry.
  if (installation?.installation_platform === "android") {
    if (!androidPilotEnabled() || !androidPathAllowed(path)) return null;
    const { data: policy } = await authLookup(supabase.from("android_agent_project_authorizations")
      .select("id,organization_id,site_id,enabled,expires_at,maximum_cameras,camera_ids,second_camera_validated_at")
      .eq("id", installation.android_authorization_id).maybeSingle());
    if (!policy || policy.organization_id !== data.organization_id || policy.site_id !== data.site_id || !validAndroidAuthorization(policy)) return null;
    const { data: scopedCameras } = await authLookup(supabase.from("cameras").select("id")
      .in("id", policy.camera_ids).eq("organization_id", data.organization_id).eq("site_id", data.site_id));
    if (!scopedCameras || scopedCameras.length !== policy.camera_ids.length) return null;
    androidAuthorization = {
      id: String(policy.id), maximumCameras: Number(policy.maximum_cameras),
      cameraIds: policy.camera_ids as string[], expiresAt: String(policy.expires_at),
    };
  }

  if (installation) {
    const claim = installationNonceClaim(supabase);
    const allowed = await verifyInstallationHttpRequest(
      request,
      {
        agentId: String(data.id),
        keyId: String(installation.key_id),
        publicKeyPem: String(installation.public_key_pem),
      },
      claim.consume,
      androidAuthorization || conventional ? {maxBodyBytes:4*1024*1024,maxReadMs:10000} : {},
    );
    if (claim.unavailable) throw new AgentAuthUnavailable();
    if (!allowed) return null;
  }

  const metadata = "metadata" in data && data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata)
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
    ...(checkClips && !conventional && !androidAuthorization && "clip_queue" in data &&
      Array.isArray(data.clip_queue) && data.clip_queue.length === 0 ? { clipClaimIdle: true as const } : {}),
    ...(androidAuthorization ? { androidAuthorization, androidMode: "pdv" as const } : {}),
    ...(conventional ? { androidMode: "conventional" as const } : {}),
  };
}
