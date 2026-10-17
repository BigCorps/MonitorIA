import { createHash } from "node:crypto";
import { pushAppForOrigin } from "./push-config";

type Db = { rpc(name: string, args?: Record<string, unknown>): Promise<{ data: unknown; error: unknown }> };
type Binding = { app_id: string; origin: string; subscription_id: string; external_alias: string };
type Request = { id: string; kind?: "admin_test" | "welcome"; bindings: Binding[] };
type Result = { app: string; status: string; targets: number; receipt?: string };
function key(request: string, app: string) {
  const bytes = createHash("sha256").update("monitoria-admin-push-test-v1:" + request + ":" + app).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const h = bytes.toString("hex");
  return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
/** Operator-only, private DB queue. No caller-supplied recipient, message or key.
 * A claim is never automatically retried, including timeout/unknown acceptance.
 * This is explicitly a test, with no event, evidence receipt or credit debit. */
export async function runAdminPushTest(input: { db: Db; keyForApp(id: string): string | undefined; fetchProvider?: typeof fetch }) {
  const { data, error } = await input.db.rpc("aviso_admin_push_test_claim");
  if (error) throw Error("admin_push_test_claim_unavailable");
  if (!data) return { status: "idle", targets: 0 };
  const request = data as Request;
  const provider = input.fetchProvider ?? fetch;
  const groups = new Map<string, { origin: string; key: string; ids: Set<string> }>();
  const results: Result[] = [];
  if (request.bindings.length > 3) {
    await input.db.rpc("aviso_admin_push_test_finish", { p_request: request.id, p_results: [{ status: "pilot_limit", targets: 0 }] });
    return { status: "pilot_limit", targets: 0 };
  }
  try {
    for (const binding of request.bindings) {
      const app = pushAppForOrigin(binding.origin), secret = input.keyForApp(binding.app_id);
      if (!app || app.appId !== binding.app_id || !secret) {
        results.push({ app: binding.app_id, status: "app_unavailable", targets: 0 }); continue;
      }
      const response = await provider(`https://api.onesignal.com/apps/${app.appId}/users/by/external_id/${encodeURIComponent(binding.external_alias)}`, {
        headers: { Authorization: "Key " + secret, Accept: "application/json" },
        redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw Error("provider_lookup_unavailable");
      const user = await response.json() as { identity?: { external_id?: string }; subscriptions?: { id?: string; type?: string; enabled?: boolean; token?: string }[] };
      const remote = user.subscriptions?.find(s => s.id === binding.subscription_id);
      const reason = user.identity?.external_id !== binding.external_alias ? "identity_mismatch"
        : !remote ? "subscription_missing" : remote.enabled !== true ? "subscription_disabled"
        : !["ChromePush", "FirefoxPush", "SafariPush", "SafariLegacyPush"].includes(remote.type ?? "") ? "subscription_type_invalid"
        : !remote.token ? "native_token_missing" : null;
      if (reason) { results.push({ app: app.appId, status: reason, targets: 0 }); continue; }
      const group = groups.get(app.appId) ?? { origin: app.origin, key: secret, ids: new Set<string>() };
      group.ids.add(binding.subscription_id); groups.set(app.appId, group);
    }
  } catch {
    await input.db.rpc("aviso_admin_push_test_finish", { p_request: request.id, p_results: [{ status: "lookup_unavailable", targets: 0 }] });
    return { status: "lookup_unavailable", targets: 0 };
  }
  const targets = [...groups.values()].reduce((n, g) => n + g.ids.size, 0);
  if (!targets) {
    await input.db.rpc("aviso_admin_push_test_finish", { p_request: request.id, p_results: results.length ? results : [{ status: "no_eligible_subscriptions", targets: 0 }] });
    return { status: "no_eligible_subscriptions", targets: 0 };
  }
  const reserved = await input.db.rpc("aviso_admin_push_test_reserve", { p_request: request.id, p_count: targets,
    p_subscriptions: [...groups.values()].flatMap(g => [...g.ids]) });
  if (reserved.error || reserved.data !== true) {
    const finished = await input.db.rpc("aviso_admin_push_test_finish", { p_request: request.id,
      p_results: [{ status: "not_authorized_or_limit", targets: 0 }] });
    if (finished.error) throw Error("admin_push_test_receipt_unavailable");
    return { status: "not_authorized_or_limit", targets: 0 };
  }
  for (const [app, group] of groups) {
    // Do not continue with further sends after uncertain acceptance.
    try {
      const response = await provider("https://api.onesignal.com/notifications", {
        method: "POST", headers: { Authorization: "Key " + group.key, "Content-Type": "application/json" },
        redirect: "error", cache: "no-store", signal: AbortSignal.timeout(7000),
        body: JSON.stringify({ app_id: app, target_channel: "push", include_subscription_ids: [...group.ids],
          idempotency_key: key(request.id, app), name: request.kind === "welcome" ? "MonitorIA — boas-vindas" : "MonitorIA — teste administrativo individual",
          headings: request.kind === "welcome" ? { pt: "Bem-vindo ao MonitorIA", en: "Welcome to MonitorIA" } : { pt: "MonitorIA · teste solicitado", en: "MonitorIA notification test" },
          contents: request.kind === "welcome" ? { pt: "Tudo pronto! Este aparelho já recebe os avisos que você escolher acompanhar nas suas câmeras. Você pode ajustar ou desativar quando quiser, em Avisos.", en: "All set! This device now receives the alerts you choose to follow from your cameras. You can adjust or turn them off anytime in Alerts." }
            : { pt: "Este é o teste de notificações que você solicitou. Não representa uma ocorrência da câmera.", en: "Requested notification test. This is not a camera event." },
          web_url: group.origin + "/dashboard/avisos" }),
      });
      if (!response.ok) { results.push({ app, status: response.status >= 500 ? "uncertain" : "rejected", targets: group.ids.size }); break; }
      const receipt = await response.json() as { id?: string; errors?: unknown };
      if (typeof receipt.id !== "string" || !receipt.id) { results.push({ app, status: "uncertain", targets: group.ids.size }); break; }
      results.push({ app, status: "accepted", targets: group.ids.size, receipt: receipt.id });
    } catch { results.push({ app, status: "uncertain", targets: group.ids.size }); break; }
  }
  const finished = await input.db.rpc("aviso_admin_push_test_finish", { p_request: request.id, p_results: results });
  if (finished.error) throw Error("admin_push_test_receipt_unavailable");
  return { status: results.some(r => r.status === "uncertain") ? "uncertain" : "completed", targets };
}
