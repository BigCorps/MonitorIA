import { createAdminClient } from "@/src/lib/supabase/admin";
import { protectCredentialHash, protectInstallationPreviewEnabled, protectInstallationTokenPattern } from "@/src/protect/installation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (data: object, status: number) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: Request) {
  if (!protectInstallationPreviewEnabled()) return reply({ error: "not_found" }, 404);
  const bearer = request.headers.get("authorization");
  const token = bearer?.startsWith("Bearer ") ? bearer.slice(7) : "";
  if (!protectInstallationTokenPattern.test(token)) return reply({ error: "unauthorized" }, 401);

  try {
    const { data, error } = await createAdminClient()
      .rpc("protect_installation_config", { p_token_hash: protectCredentialHash("installation", token) }).maybeSingle();
    if (error) return reply({ error: "config_unavailable" }, 503);
    if (!data || typeof data !== "object") return reply({ error: "unauthorized" }, 401);
    return reply(data, 200);
  } catch { return reply({ error: "config_unavailable" }, 503); }
}
