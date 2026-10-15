import { createHmac, randomUUID } from "node:crypto";
import { AVISOS_DELIVERY_ENABLED, pushAppForOrigin, type PushApp } from "./push-config";
import type { PushContext } from "./push-types";

export type PushActor = { userId: string; organizationId: string };
export class PushAccessError extends Error {
  constructor(public readonly status: number, public readonly code: string) { super(code); }
}
export const PUSH_DEVICE_COOKIE = "__Host-monitoria-push-device";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function pushExternalId(actor: PushActor, app: PushApp, nonce: string, secret: string) {
  return "mwp_" + createHmac("sha256", secret).update(JSON.stringify([
    "monitoria-push-v1", app.origin, app.appId, actor.organizationId, actor.userId, nonce,
  ])).digest("base64url");
}
function deviceNonce(request: Request) {
  const matches = (request.headers.get("cookie") ?? "").split(";").map(item => item.trim())
    .filter(item => item.startsWith(PUSH_DEVICE_COOKIE + "="));
  if (matches.length !== 1) return null;
  const value = matches[0].slice(PUSH_DEVICE_COOKIE.length + 1);
  return uuid.test(value) ? value : null;
}
const headers = { "Cache-Control": "private, no-store", "Vary": "Cookie, Origin", "X-Content-Type-Options": "nosniff" };
function json(data: unknown, status = 200, extra: Record<string, string> = {}) {
  return Response.json(data, { status, headers: { ...headers, ...extra } });
}
export function assertSameOrigin(request: Request) {
  const origin = new URL(request.url).origin;
  if (request.headers.get("origin") !== origin || request.headers.get("sec-fetch-site") === "cross-site") {
    throw new PushAccessError(403, "origin_invalid");
  }
  return origin;
}
type Dependencies = {
  actor: () => Promise<PushActor>;
  env: Record<string, string | undefined>;
  limit: (actor: PushActor) => Promise<boolean>;
  fetchProvider?: typeof fetch;
};
/** REST checks consistency only; Web v16 has no supported JWT Identity Verification. Never dispatch from this receipt. */
export function createPushHandlers(deps: Dependencies) {
  const provider = deps.fetchProvider ?? fetch;
  const configured = (app: PushApp) => deps.env.MONITORIA_WEB_PUSH_ENROLLMENT_ENABLED === "true"
    && (deps.env.MONITORIA_PUSH_IDENTITY_SECRET?.length ?? 0) >= 32
    && Boolean(deps.env[app.variant === "vip" ? "ONESIGNAL_VIP_REST_API_KEY" : "ONESIGNAL_STANDARD_REST_API_KEY"]?.trim());
  function state(origin: string, actor?: PushActor): PushContext {
    const app = pushAppForOrigin(origin);
    return { ok: true, status: !app ? "origin_unavailable" : configured(app) ? "ready" : "configuration_pending",
      origin, appId: app?.appId ?? null, registrationEnabled: Boolean(app && configured(app)), deliveryEnabled: AVISOS_DELIVERY_ENABLED,
      ...(actor && app && configured(app) ? { sessionKey: pushExternalId(actor, app, "session-scope", deps.env.MONITORIA_PUSH_IDENTITY_SECRET!) } : {}) };
  }
  const safe = (handler: (request: Request) => Promise<Response>) => async (request: Request) => {
    try { return await handler(request); }
    catch (error) {
      if (error instanceof PushAccessError) return json({ ok: false, error: error.code }, error.status, error.status === 429 ? { "Retry-After": "60" } : {});
      return json({ ok: false, error: "push_unavailable" }, 503);
    }
  };
  return {
    GET: safe(async request => {
      const actor = await deps.actor();
      const origin = new URL(request.url).origin;
      const app = pushAppForOrigin(origin), nonce = deviceNonce(request);
      return json({ ...state(origin, actor),
        ...(app && configured(app) && nonce ? {
          externalId: pushExternalId(actor, app, nonce, deps.env.MONITORIA_PUSH_IDENTITY_SECRET!),
        } : {}),
      });
    }),
    POST: safe(async request => {
      const origin = assertSameOrigin(request);
      const app = pushAppForOrigin(origin);
      if (!app) throw new PushAccessError(403, "origin_unavailable");
      const actor = await deps.actor();
      if (!configured(app)) return json(state(origin), 503);
      if (Number(request.headers.get("content-length") ?? 0) > 1024) throw new PushAccessError(400, "invalid_request");
      const raw = await request.text();
      if (raw.length > 1024) throw new PushAccessError(400, "invalid_request");
      let body: Record<string, unknown>;
      try { body = JSON.parse(raw); } catch { throw new PushAccessError(400, "invalid_request"); }
      if (!body || Array.isArray(body) || typeof body !== "object") throw new PushAccessError(400, "invalid_request");
      const keys = Object.keys(body).sort().join(",");
      const preparing = body.action === "prepare" && body.consent === true && keys === "action,consent";
      const confirming = body.action === "confirm" && typeof body.subscriptionId === "string" && uuid.test(body.subscriptionId)
        && keys === "action,subscriptionId";
      if (!preparing && !confirming) throw new PushAccessError(400, "invalid_request");
      if (!await deps.limit(actor)) throw new PushAccessError(429, "too_many_requests");
      const existingNonce = deviceNonce(request);
      if (confirming && !existingNonce) throw new PushAccessError(409, "push_context_missing");
      const nonce = existingNonce ?? randomUUID();
      const externalId = pushExternalId(actor, app, nonce, deps.env.MONITORIA_PUSH_IDENTITY_SECRET!);
      if (preparing) return json({ ...state(origin, actor), externalId }, 200, {
        "Set-Cookie": PUSH_DEVICE_COOKIE + "=" + nonce + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000",
      });
      const key = deps.env[app.variant === "vip" ? "ONESIGNAL_VIP_REST_API_KEY" : "ONESIGNAL_STANDARD_REST_API_KEY"]!;
      const response = await provider("https://api.onesignal.com/apps/" + app.appId + "/users/by/external_id/" + encodeURIComponent(externalId), {
        method: "GET", cache: "no-store", redirect: "error",
        headers: { Authorization: "Key " + key, Accept: "application/json" },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new PushAccessError(503, "push_confirmation_unavailable");
      const remote = await response.json() as { identity?: { external_id?: string }; subscriptions?: Array<{ id?: string; enabled?: boolean; type?: string }> };
      const subscription = Array.isArray(remote.subscriptions) ? remote.subscriptions.find(item => item.id === body.subscriptionId) : null;
      if (remote.identity?.external_id !== externalId || subscription?.enabled !== true ||
        !["ChromePush", "FirefoxPush", "SafariPush"].includes(subscription.type ?? "")) {
        throw new PushAccessError(409, "push_not_confirmed");
      }
      return json({ ok: true, confirmed: true, persisted: false, deliveryEnabled: false });
    }),
    DELETE: safe(async request => {
      // Safe even after session expiry: clear ONLY this host's local binding. No user data or provider mutation.
      assertSameOrigin(request);
      return new Response(null, { status: 204, headers: { ...headers,
        "Set-Cookie": PUSH_DEVICE_COOKIE + "=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
      } });
    }),
  };
}
