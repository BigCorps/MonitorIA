import { hashPairingCode } from "@/src/lib/agent-security";
import { protectPilotToken } from "@/src/lib/protect-pilot-pairing";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { consumeRateLimit } from "@/src/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const reply = (status: number, token?: string) => Response.json(
  token ? { token } : { ok: false },
  { status, headers: { "Cache-Control": "no-store" } },
);

export function GET() {
  const env = process.env;
  const now = Date.now();
  const expires = Date.parse(env.MONITORIA_PROTECT_PILOT_EXPIRES_AT ?? "");
  const providerKey = env.MONITORIA_PROTECT_PILOT_PUSH_ORIGIN === "https://vip.monitoria.cam"
    ? env.ONESIGNAL_VIP_REST_API_KEY : env.ONESIGNAL_STANDARD_REST_API_KEY;
  const enabled = env.VERCEL_ENV !== "production" && expires > now && expires - now <= 7 * 86400_000;
  const missing = !enabled ? ["pilot_window"] : [
    ...(!env.MONITORIA_PROTECT_PILOT_SITE_ID || !env.MONITORIA_PROTECT_PILOT_BINDING_ID ? ["pilot_scope"] : []),
    ...(!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY ? ["database"] : []),
    ...(!providerKey ? ["push_provider"] : []),
    ...((env.MONITORIA_AGENT_SECRET?.length ?? 0) < 32 ? ["agent_pairing"] : []),
    ...((env.MONITORIA_PUSH_IDENTITY_SECRET?.length ?? 0) < 32 ? ["push_identity"] : []),
  ];
  return Response.json({ ready: missing.length === 0, missing },
    { status: missing.length ? 503 : 200, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (GET().status !== 200) return reply(503);
  const { MONITORIA_PROTECT_PILOT_SITE_ID: site, MONITORIA_PROTECT_PILOT_BINDING_ID: binding,
    MONITORIA_PROTECT_PILOT_EXPIRES_AT: deadline, MONITORIA_PUSH_IDENTITY_SECRET: secret } = process.env;
  const now = Date.now();
  const expires = Date.parse(deadline ?? "");
  if (process.env.VERCEL_ENV === "production" || !site || !binding || !secret || secret.length < 32 ||
      !(expires > now && expires - now <= 7 * 86400_000)) return reply(404);
  const length = Number(request.headers.get("content-length"));
  if (length < 1 || length > 128 || !request.body) return reply(400);
  const reader = request.body.getReader();
  let input = "";
  try {
    while (true) {
      const value = await reader.read();
      if (value.done) break;
      input += Buffer.from(value.value).toString("latin1");
      if (input.length > 128) {
        void reader.cancel().catch(() => {});
        return reply(400);
      }
    }
  } catch { return reply(400); }
  finally { reader.releaseLock(); }
  let code: unknown;
  try { code = JSON.parse(input)?.code; } catch { return reply(400); }
  if (typeof code !== "string" || !/^[A-Za-z0-9-]{8,40}$/.test(code)) return reply(400);
  try {
    const limit = await consumeRateLimit({ scope: "protect-pilot-pair", subject: site, limit: 10, windowSeconds: 900 });
    if (!limit.allowed) return reply(429);
    const db = createAdminClient();
    const stamp = new Date(now).toISOString();
    const { data: recipient, error: recipientError } = await db.from("aviso_push_bindings")
      .select("user_id,organization_id").eq("id", binding).is("revoked_at", null).gt("expires_at", stamp).maybeSingle();
    if (recipientError) return reply(503);
    if (!recipient) return reply(404);
    const { data: member, error: memberError } = await db.from("organization_members").select("user_id")
      .eq("organization_id", recipient.organization_id).eq("user_id", recipient.user_id).maybeSingle();
    if (memberError) return reply(503);
    if (!member) return reply(404);
    // Consume the existing site's short-lived code with a compare-and-set.
    // The regular camera RPC replaces the active computer and must not be used here.
    const { data: paired, error } = await db.from("agent_pairing_codes")
      .update({ used_at: stamp }).eq("code_hash", hashPairingCode(code)).eq("site_id", site)
      .eq("organization_id", recipient.organization_id).eq("created_by", recipient.user_id)
      .is("camera_id", null).is("used_at", null).is("revoked_at", null).gt("expires_at", stamp)
      .select("id").maybeSingle();
    if (error) return reply(503);
    if (!paired) return reply(404);
    return reply(200, protectPilotToken(secret, site, paired.id, binding, expires));
  } catch { return reply(503); }
}
