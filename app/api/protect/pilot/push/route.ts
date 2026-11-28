import { createHmac } from "node:crypto";
import { verifyProtectPilotToken } from "@/src/lib/protect-pilot-pairing";
import { pushAppForOrigin } from "@/src/avisos/push-config";
import { consumeRateLimit } from "@/src/lib/rate-limit";
import { createAdminClient } from "@/src/lib/supabase/admin";

export const runtime = "nodejs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const bindingUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const messages = new Map([
  ["test", "Seu celular está pronto para receber avisos do piloto."],
  ["absent", "A maquininha cadastrada deixou de ser detectada. Confira se ela permanece no estabelecimento."],
  ["returned", "A maquininha cadastrada voltou a ser detectada na rede autorizada."],
  ["interrupted", "A comunicação com a rede monitorada foi interrompida."],
  ["resumed", "A comunicação com a rede monitorada foi restabelecida."],
]);

function reply(status: number) {
  return Response.json({ accepted: status === 200, providerAccepted: status === 200, deviceDeliveryConfirmed: false }, { status, headers: { "Cache-Control": "no-store" } });
}

/** Private, expiring pilot for one site and one enrolled device. */
export async function POST(request: Request) {
  const env = process.env;
  const incoming = request.headers.get("authorization") ?? "";
  const deadline = Date.parse(env.MONITORIA_PROTECT_PILOT_EXPIRES_AT ?? "");
  const now = Date.now();

  const siteId = env.MONITORIA_PROTECT_PILOT_SITE_ID;
  const bindingId = env.MONITORIA_PROTECT_PILOT_BINDING_ID;
  const app = pushAppForOrigin(env.MONITORIA_PROTECT_PILOT_PUSH_ORIGIN ?? "");
  const key = app?.variant === "vip" ? env.ONESIGNAL_VIP_REST_API_KEY : env.ONESIGNAL_STANDARD_REST_API_KEY;
  const signingKey = env.MONITORIA_PUSH_IDENTITY_SECRET;
  if (env.VERCEL_ENV === "production" || !siteId || !bindingUuid.test(siteId) ||
      !bindingId || !bindingUuid.test(bindingId) || !app || !key || !signingKey || signingKey.length < 32) {
    return reply(404);
  }

  const pairingId = verifyProtectPilotToken(incoming, signingKey, siteId, bindingId, deadline, now);
  if (!pairingId) return reply(404);

  // This endpoint accepts only a small fixed event envelope.
  const length = Number(request.headers.get("content-length"));
  if (!Number.isInteger(length) || length < 1 || length > 512 || !request.body) return reply(400);
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.length;
      if (size > 512) {
        void reader.cancel().catch(() => {});
        return reply(400);
      }
      chunks.push(part.value);
    }
  } catch {
    return reply(400);
  } finally {
    reader.releaseLock();
  }

  let event;
  try { event = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return reply(400); }
  if (!event || typeof event !== "object" || Object.keys(event).length !== 3 ||
      typeof event.id !== "string" || !uuid.test(event.id) || !Number.isInteger(event.at)) return reply(400);
  const message = messages.get(event.kind);
  const age = now - event.at * 1000;
  if (!message || age > 90_000 || age < -15_000) return reply(400);

  try {
    const db = createAdminClient();
    const { data: site, error: siteError } = await db.from("sites")
      .select("organization_id,name").eq("id", siteId).maybeSingle();
    if (siteError || !site) return reply(503);
    const { data: binding, error: bindingError } = await db.from("aviso_push_bindings")
      .select("subscription_id,user_id,external_alias").eq("id", bindingId).eq("organization_id", site.organization_id)
      .eq("origin", app.origin).eq("app_id", app.appId).is("revoked_at", null)
      .gt("expires_at", new Date(now).toISOString()).maybeSingle();
    if (bindingError) return reply(503);
    if (!binding?.subscription_id || !bindingUuid.test(binding.subscription_id) || !binding.external_alias) return reply(404);
    const { data: pairing, error: pairingError } = await db.from("agent_pairing_codes").select("id")
      .eq("id", pairingId).eq("site_id", siteId).eq("organization_id", site.organization_id)
      .eq("created_by", binding.user_id).is("revoked_at", null).not("used_at", "is", null).maybeSingle();
    if (pairingError) return reply(503);
    if (!pairing) return reply(404);
    const { data: member, error: memberError } = await db.from("organization_members")
      .select("user_id").eq("organization_id", site.organization_id).eq("user_id", binding.user_id).maybeSingle();
    if (memberError) return reply(503);
    if (!member) return reply(404);
    const limit = await consumeRateLimit({ scope: "protect-pilot-push", subject: siteId, limit: 12, windowSeconds: 3600 });
    if (!limit.allowed) return reply(429);

    const checked = await fetch(
      "https://api.onesignal.com/apps/" + app.appId + "/users/by/external_id/" + encodeURIComponent(binding.external_alias),
      { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3000), headers: { Authorization: "Key " + key } },
    );
    if (!checked.ok) return reply(503);
    const remote = await checked.json();
    if (remote.identity?.external_id !== binding.external_alias ||
        !remote.subscriptions?.some((subscription: { id?: string; enabled?: boolean; type?: string }) =>
          subscription.id === binding.subscription_id && subscription.enabled === true &&
          ["ChromePush", "FirefoxPush", "SafariPush", "SafariLegacyPush"].includes(subscription.type ?? ""))) return reply(404);

    const digest = createHmac("sha256", signingKey)
      .update(JSON.stringify(["protect-pilot", siteId, bindingId, event.id])).digest();
    digest[6] = (digest[6] & 0x0f) | 0x40;
    digest[8] = (digest[8] & 0x3f) | 0x80;
    const hex = digest.subarray(0, 16).toString("hex");
    const idempotencyKey = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");

    const siteName = typeof site.name === "string" ? site.name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 100) : "";
    const network = siteName ? "na rede de " + siteName : "na rede autorizada";
    const title = event.kind === "absent" ? "MonitorIA Protect — Maquininha ausente"
      : event.kind === "returned" ? "MonitorIA Protect — Conexão restabelecida" : "MonitorIA Protect";
    // Device names exist only in the local inventory and cannot be verified here.
    const content = event.kind === "absent"
      ? "A maquininha deixou de ser detectada " + network + ". Verifique se ela permanece no local."
      : event.kind === "returned" ? "A maquininha voltou a ser detectada " + network + "." : message;

    const response = await fetch("https://api.onesignal.com/notifications", {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3000),
      headers: { Authorization: "Key " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        app_id: app.appId, target_channel: "push", include_subscription_ids: [binding.subscription_id],
        idempotency_key: idempotencyKey, ttl: 90, headings: { en: title, pt: title },
        contents: { en: content, pt: content }, web_url: app.origin + "/dashboard/avisos",
      }),
    });
    if (!response.ok) return reply(503);
    const receipt = await response.json();
    return reply(typeof receipt.id === "string" && receipt.id ? 200 : 503);
  } catch {
    return reply(503);
  }
}
