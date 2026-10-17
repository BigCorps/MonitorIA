import { createHmac, randomUUID } from "node:crypto";
import { AVISOS_DELIVERY_ENABLED, pushAppForOrigin, type PushApp } from "./push-config";
import type { PushContext } from "./push-types";

export type PushActor = { userId: string; organizationId: string; sessionId?: string };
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
export function deviceNonce(request: Request) {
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
export type PushStore = {
  matchesBinding?: (input: { origin: string; deviceId: string; externalId: string; generation: number }) => Promise<boolean>;
  call(action: "status" | "read" | "prepare" | "confirm" | "revoke", input: { origin: string; deviceId: string; actor?: PushActor; externalId?: string; generation?: number; subscriptionId?: string; sessionId?: string }): Promise<{ generation?: number; expiresAt?: string; persisted?: boolean; revoked?: boolean; enrollmentEnabled?: boolean } | null>;
};
async function readPushBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new PushAccessError(400,"invalid_request");
  const buffer = new Uint8Array(1024); let size=0;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new PushAccessError(400,"invalid_request")),3000);});
  try {
    for (;;) {
      const chunk=await Promise.race([reader.read(),deadline]);if(chunk.done)break;
      if(chunk.value.byteLength>buffer.length-size)throw new PushAccessError(400,"invalid_request");
      buffer.set(chunk.value,size);size+=chunk.value.byteLength;
    }
    return new TextDecoder("utf-8",{fatal:true}).decode(buffer.subarray(0,size));
  } catch {void reader.cancel().catch(()=>{});throw new PushAccessError(400,"invalid_request");}
  finally {if(timer)clearTimeout(timer);reader.releaseLock();}
}
type Dependencies = {
  store?: PushStore;
  actor: (request?: Request) => Promise<PushActor>;
  env: Record<string, string | undefined>;
  limit: (actor: PushActor) => Promise<boolean>;
  fetchProvider?: typeof fetch;
};
/** REST checks consistency only; Web v16 has no supported JWT Identity Verification. Persistence is separate from delivery authorization; dispatch revalidates the durable binding. */
export function createPushHandlers(deps: Dependencies) {
  const provider = deps.fetchProvider ?? fetch;
  const configured = (app: PushApp) => deps.env.MONITORIA_WEB_PUSH_ENROLLMENT_ENABLED === "true"
    && (deps.env.MONITORIA_PUSH_IDENTITY_SECRET?.length ?? 0) >= 32
    && Boolean(deps.env[app.variant === "vip" ? "ONESIGNAL_VIP_REST_API_KEY" : "ONESIGNAL_STANDARD_REST_API_KEY"]?.trim());
  function state(origin: string, actor?: PushActor, databaseReady = false): PushContext {
    const app = pushAppForOrigin(origin);
    return { ok: true, status: !app ? "origin_unavailable" : configured(app) && databaseReady ? "ready" : "configuration_pending",
      origin, appId: app?.appId ?? null, registrationEnabled: Boolean(app && configured(app) && databaseReady), deliveryEnabled: AVISOS_DELIVERY_ENABLED,
      ...(actor && app && configured(app) && databaseReady ? { sessionKey: pushExternalId(actor, app, "session-scope", deps.env.MONITORIA_PUSH_IDENTITY_SECRET!) } : {}) };
  }
  const safe = (handler: (request: Request) => Promise<Response>) => async (request: Request) => {
    try { return await handler(request); }
    catch (error) {
      // Field QA: log only route class, variant and stable failure category.
      // Never include user identifiers, device IDs, cookies, credentials or payloads.
      if (request.method === "POST") {
        const variant = pushAppForOrigin(new URL(request.url).origin)?.variant ?? "unknown";
        console.warn("avisos_push_activation_failure", {
          variant, category: error instanceof PushAccessError ? error.code : "unexpected_server_error",
        });
      }
      if (error instanceof PushAccessError) return json({ ok: false, error: error.code }, error.status, error.status === 429 ? { "Retry-After": "60" } : {});
      return json({ ok: false, error: "push_unavailable" }, 503);
    }
  };
  return {
    GET: safe(async request => {
      const actor = await deps.actor(request);
      const origin = new URL(request.url).origin;
      const app = pushAppForOrigin(origin), nonce = deviceNonce(request);
      const runtime = app && configured(app) && deps.store ? await deps.store.call("status", {origin,deviceId:nonce ?? "00000000-0000-4000-8000-000000000000"}) : null;
      const lease = runtime?.enrollmentEnabled && app && configured(app) && nonce && deps.store ? await deps.store.call("read", { origin, deviceId: nonce, actor }) : null;
      return json({ ...state(origin, actor, runtime?.enrollmentEnabled === true),
        ...(app && configured(app) && nonce && lease ? {
          generation: lease.generation, expiresAt: lease.expiresAt,
          externalId: pushExternalId(actor, app, nonce, deps.env.MONITORIA_PUSH_IDENTITY_SECRET!),
        } : {}),
      });
    }),
    POST: safe(async request => {
      const origin = assertSameOrigin(request);
      const app = pushAppForOrigin(origin);
      if (!app) throw new PushAccessError(403, "origin_unavailable");
      const actor = await deps.actor(request);
      if (!configured(app)) return json(state(origin), 503);
      if (Number(request.headers.get("content-length") ?? 0) > 1024) throw new PushAccessError(400, "invalid_request");
      const raw = await readPushBody(request);
      if (raw.length > 1024) throw new PushAccessError(400, "invalid_request");
      let body: Record<string, unknown>;
      try { body = JSON.parse(raw); } catch { throw new PushAccessError(400, "invalid_request"); }
      if (!body || Array.isArray(body) || typeof body !== "object") throw new PushAccessError(400, "invalid_request");
      const keys = Object.keys(body).sort().join(",");
      const preparing = body.action === "prepare" && body.consent === true && keys === "action,consent";
      const confirming = body.action === "confirm" && typeof body.subscriptionId === "string" && uuid.test(body.subscriptionId)
        && Number.isSafeInteger(body.generation) && Number(body.generation)>0 && keys === "action,generation,subscriptionId";
      if (!preparing && !confirming) throw new PushAccessError(400, "invalid_request");
      if (!await deps.limit(actor)) throw new PushAccessError(429, "too_many_requests");
      const existingNonce = deviceNonce(request);
      if (confirming && !existingNonce) throw new PushAccessError(409, "push_context_missing");
      const nonce = existingNonce ?? randomUUID();
      const externalId = pushExternalId(actor, app, nonce, deps.env.MONITORIA_PUSH_IDENTITY_SECRET!);
      if (!deps.store) throw new PushAccessError(503, "push_persistence_unavailable");
      if (preparing) {
        const lease = await deps.store.call("prepare", { origin, deviceId: nonce, actor, externalId });
        if (!lease?.generation || !lease.expiresAt) throw new PushAccessError(503, "push_persistence_unavailable");
        console.info("avisos_push_stage", { variant: app.variant, stage: "prepare_ok" });
        return json({ ...state(origin, actor, true), externalId, generation: lease.generation, expiresAt: lease.expiresAt }, 200, {
        "Set-Cookie": PUSH_DEVICE_COOKIE + "=" + nonce + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000",
      });
      }
      const key = deps.env[app.variant === "vip" ? "ONESIGNAL_VIP_REST_API_KEY" : "ONESIGNAL_STANDARD_REST_API_KEY"]!;
      // The provider can briefly lag behind a freshly granted browser permission.
      // Retry READ-ONLY lookup once. Never create an alias or subscription server-side,
      // accept a mismatched identity, or turn a provider error into confirmation.
      let providerVerified = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await provider("https://api.onesignal.com/apps/" + app.appId + "/users/by/external_id/" + encodeURIComponent(externalId), {
          method: "GET", cache: "no-store", redirect: "error",
          headers: { Authorization: "Key " + key, Accept: "application/json" },
          signal: AbortSignal.timeout(4000),
        });
        if (response.status === 401 || response.status === 403) {
          console.warn("avisos_push_provider_auth_rejected", { variant: app.variant, status: response.status });
          throw new PushAccessError(503, "push_provider_configuration_unavailable");
        }
        if (response.status === 404) {
          if (attempt === 0) { await new Promise(resolve => setTimeout(resolve, 850)); continue; }
          console.warn("avisos_push_provider_pending", { variant: app.variant, state: "user_not_found" });
          throw new PushAccessError(503, "push_confirmation_pending");
        }
        if (!response.ok) {
          console.warn("avisos_push_provider_unavailable", { variant: app.variant, status: response.status });
          throw new PushAccessError(503, "push_confirmation_unavailable");
        }
        let remote: { identity?: { external_id?: string }; subscriptions?: Array<{ id?: string; enabled?: boolean; type?: string }> };
        try { remote = await response.json(); }
        catch { throw new PushAccessError(503, "push_confirmation_unavailable"); }
        if (remote?.identity?.external_id !== externalId) {
          console.warn("avisos_push_identity_mismatch", { variant: app.variant });
          throw new PushAccessError(409, "push_identity_mismatch");
        }
        const subscription = Array.isArray(remote.subscriptions)
          ? remote.subscriptions.find(item => item.id === body.subscriptionId) : null;
        if (!subscription) {
          if (attempt === 0) { await new Promise(resolve => setTimeout(resolve, 850)); continue; }
          console.warn("avisos_push_provider_pending", { variant: app.variant, state: "subscription_not_found" });
          throw new PushAccessError(503, "push_confirmation_pending");
        }
        // The API has already matched the exact external identity and subscription ID.
        // Categorize remaining failures without logging the provider payload, account,
        // subscription identifier or auth token. Do not bind an inactive subscription.
        const validWebType = ["ChromePush", "FirefoxPush", "SafariPush", "SafariLegacyPush"].includes(subscription.type ?? "");
        // OneSignal enables a fresh subscription shortly after creating it.
        if (subscription.enabled !== true && validWebType && attempt === 0) { await new Promise(resolve => setTimeout(resolve, 850)); continue; }
        if (subscription.enabled !== true || !validWebType) {
          console.warn("avisos_push_provider_subscription_not_ready", {
            variant: app.variant,
            enabled: subscription.enabled === true ? "yes" : subscription.enabled === false ? "no" : "missing",
            webType: validWebType ? "recognized" : "unsupported",
          });
          throw new PushAccessError(409, "push_not_confirmed");
        }
        providerVerified = true;
        break;
      }
      if (!providerVerified) throw new PushAccessError(503, "push_confirmation_pending");
      // Revalidate Auth/MFA and membership again after the external request. SQL CAS
      // rejects logout, organization changes and confirmations from stale tabs.
      const fresh = await deps.actor(request);
      if (fresh.userId !== actor.userId || fresh.organizationId !== actor.organizationId || fresh.sessionId !== actor.sessionId) throw new PushAccessError(409, "push_context_changed");
      const receipt = await deps.store.call("confirm", { origin, deviceId: nonce, actor: fresh, externalId, generation: Number(body.generation), subscriptionId: String(body.subscriptionId) });
      if (receipt?.persisted !== true) throw new PushAccessError(503, "push_persistence_unavailable");
      console.info("avisos_push_stage", { variant: app.variant, stage: "confirm_ok" });
      return json({ ok: true, confirmed: true, persisted: true, deliveryEnabled: false });
    }),
    DELETE: safe(async request => {
      // Possession of this host-only HttpOnly random capability permits revocation
      // only. It cannot enroll/read another actor, even after session expiration.
      const origin = assertSameOrigin(request);
      const nonce = deviceNonce(request);
      const generation = Number(request.headers.get("x-monitoria-push-generation"));
      const reason = request.headers.get("x-monitoria-push-reason") === "account_change" ? "account_change"
        : request.headers.get("x-monitoria-push-reason") === "logout" ? "logout" : "manual";
      if (nonce) {
        if (!deps.store) throw new PushAccessError(503, "push_revocation_unavailable");
        if (reason === "account_change") {
          const expectedAlias = request.headers.get("x-monitoria-push-alias") ?? "";
          if (!Number.isSafeInteger(generation) || generation < 1 || !/^mwp_[A-Za-z0-9_-]{43}$/.test(expectedAlias))
            throw new PushAccessError(400, "invalid_request");
          if (!deps.store.matchesBinding || !await deps.store.matchesBinding({origin,deviceId:nonce,externalId:expectedAlias,generation}))
            return new Response(null, {status:204,headers});
        }
        const receipt = await deps.store.call("revoke", { origin, deviceId: nonce, generation: Number.isSafeInteger(generation) && generation>0 ? generation : undefined });
        if (receipt?.revoked !== true) throw new PushAccessError(503, "push_revocation_unavailable");
        console.info("avisos_push_stage", { variant: pushAppForOrigin(origin)?.variant, stage: "revoke", reason });
      }
      // Keep the device cookie: aviso_push_device binds an OneSignal subscription to
      // one device forever (subscription_owned_elsewhere, even when revoked). A new
      // nonce would block re-activation in the same browser. The row stays revoked
      // until an authenticated prepare renews it.
      return new Response(null, {status:204,headers});
    }),
  };
}
