import { createClient } from "npm:@supabase/supabase-js@2.110.9";
import { readProtectCharge } from "./confirmation.ts";
import { reconcileProtectCharge, type ChargeClaim } from "./reconcile.ts";

const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const bankKey = Deno.env.get("BANCO_INTER_API_KEY") ?? "";
const bridge = (Deno.env.get("BANCO_INTER_BRIDGE_BASE_URL") ?? "https://inter.btsolucao.com.br").replace(/\/$/, "");
const admin = createClient(supabaseUrl, key, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const reply = (body: Record<string, unknown>, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const bankHeaders = { Authorization: "Bearer " + bankKey, "Content-Type": "application/json" };

async function isServiceCaller(request: Request) {
  const encoder = new TextEncoder();
  const digest = async (value: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
  const incoming = request.headers.get("authorization");
  if (!key || !incoming || incoming.length > 4096 || !/^Bearer [A-Za-z0-9._-]+$/.test(incoming)) return false;
  const left = await digest(incoming);
  const right = await digest("Bearer " + key);
  if (left.reduce((diff, value, i) => diff | (value ^ right[i]), 0) === 0) return true;
  // A separate valid service credential is supported only after PostgREST
  // verifies the caller's bearer and executes the service-role-only RPC.
  // The value in the request's Authorization header stays the caller's value.
  try {
    const proof = await fetch(supabaseUrl + "/rest/v1/rpc/protect_release_pix_settings", {
      method: "POST",
      headers: { apikey: incoming.slice(7), Authorization: incoming, "Content-Type": "application/json" },
      body: "{}", redirect: "error", signal: AbortSignal.timeout(4500),
    });
    return proof.status === 200;
  } catch {
    return false;
  }
}

const previewOrganization = Deno.env.get("MONITORIA_PROTECT_PIX_PREVIEW_ORG")?.trim().toLowerCase();
const configuredScope = Deno.env.get("MONITORIA_PROTECT_PIX_SCOPE_MODE");
const ports = {
  rpc: async (name: string, args: Record<string, unknown>) => {
    const { data, error } = await admin.rpc(name, args);
    return { data, error };
  },
  readBank: async (txid: string) => {
    const response = await fetch(bridge + "/get.php?txid=" + encodeURIComponent(txid), {
      headers: bankHeaders, redirect: "error", signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error("bank_check_unavailable");
    return await response.json() as unknown;
  },
};

async function reconcile(organization: string, order: string | null) {
  const { data, error } = await admin.rpc("protect_claim_pix_checks", {
    p_org: organization, p_order: order, p_limit: order ? 1 : 5,
  });
  if (error) throw new Error("protect_pix_claim_failed");
  return await Promise.all(((data ?? []) as ChargeClaim[]).map(claim =>
    reconcileProtectCharge(claim, organization, ports).catch(() => "unavailable" as const)));
}

async function reconcileOrganization(organization: string) {
  const { data: flagged, error } = await admin.rpc("protect_flag_unconfirmed_pix", { p_org: organization });
  if (error) throw new Error("protect_pix_recovery_failed");
  const outcomes = await reconcile(organization, null);
  return { checked: outcomes.length, confirmed: outcomes.filter(item => item === "paid").length,
    review: Number(flagged ?? 0) + outcomes.filter(item => item === "review").length,
    unavailable: outcomes.filter(item => item === "unavailable").length };
}

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  if (!(await isServiceCaller(request))) return reply({ error: "forbidden" }, 403);
  const payload = await request.json().catch(() => null);
  const settings = !configuredScope || configuredScope === "managed" ? await admin.rpc("protect_release_pix_settings") : null;
  const managesReservation = typeof payload?.organization === "string" &&
    settings?.data?.organization_id === payload.organization.toLowerCase();
  const scopeMode = configuredScope ?? (settings?.data?.general_enabled === true || managesReservation || !previewOrganization ? "managed" : "preview");
  const managedScope = scopeMode === "managed";
  const generalScope = scopeMode === "general" || (managedScope && settings?.data?.general_enabled === true);
  const releaseScope = scopeMode === "release" || generalScope || managedScope;
  if (settings?.error) return reply({ error: "protect_pix_config_unavailable" }, 503);
  const authorizedOrganization = managedScope
    ? settings?.data?.organization_id
    : releaseScope ? Deno.env.get("MONITORIA_PROTECT_RELEASE_ORG")?.trim().toLowerCase() : previewOrganization;
  const enabled = managedScope ? settings?.data?.enabled === true && Deno.env.get("MONITORIA_PROTECT_PIX_ENABLED") !== "false"
    : Deno.env.get("MONITORIA_PROTECT_PIX_ENABLED") === "true";
  const reconciliation = managedScope ? enabled && Deno.env.get("MONITORIA_PROTECT_PIX_RECONCILIATION_ENABLED") !== "false"
    : Deno.env.get("MONITORIA_PROTECT_PIX_RECONCILIATION_ENABLED") === "true";
  if (!bankKey || !enabled || !["managed", "preview", "release", "general"].includes(scopeMode) ||
      (!generalScope && (!authorizedOrganization || !uuid.test(authorizedOrganization)))) {
    return reply({ error: "protect_pix_disabled" }, 503);
  }

  if (payload?.action === "reconcile_all") {
    if (!generalScope || !reconciliation ||
        Object.keys(payload).length !== 1) return reply({ error: "reconciliation_disabled" }, 403);
    const { data, error } = await admin.rpc("protect_pix_work_organizations");
    if (error || !Array.isArray(data)) return reply({ error: "reconciliation_unavailable" }, 503);
    const results = await Promise.allSettled(data.map(row => reconcileOrganization(row.organization_id)));
    const total = { checked: 0, confirmed: 0, review: 0, unavailable: 0 };
    for (const result of results) {
      if (result.status === "rejected") total.unavailable++;
      else {
        total.checked += result.value.checked;
        total.confirmed += result.value.confirmed;
        total.review += result.value.review;
        total.unavailable += result.value.unavailable;
      }
    }
    return reply({ status: "processed", ...total });
  }
  if (!payload || typeof payload.organization !== "string" || !uuid.test(payload.organization)) return reply({ error: "invalid_request" }, 400);
  const organization = payload.organization.toLowerCase();
  if (!generalScope && organization !== authorizedOrganization) return reply({ error: "forbidden" }, 403);
  if (payload.action === "reconcile") {
    if (!reconciliation ||
        Object.keys(payload).some(key => !["organization", "action"].includes(key))) return reply({ error: "reconciliation_disabled" }, 403);
    try {
      return reply({ status: "processed", ...await reconcileOrganization(organization) });
    } catch { return reply({ error: "reconciliation_unavailable" }, 503); }
  }

  if (![payload.order, payload.actor].every(value => typeof value === "string" && uuid.test(value)) ||
      !["create", "check"].includes(payload.action)) return reply({ error: "invalid_request" }, 400);

  const { order, actor, action } = payload;
  const { data: member, error: memberError } = await admin.from("organization_members")
    .select("role").eq("organization_id", organization).eq("user_id", actor).maybeSingle();
  if (memberError || !member || !["owner", "admin"].includes(member.role)) return reply({ error: "forbidden" }, 403);
  const { data: invoice, error: orderError } = await admin.from("protect_orders")
    .select("amount_cents,paid_at,purpose").eq("id", order).eq("organization_id", organization).maybeSingle();
  if (orderError) return reply({ error: "order_unavailable" }, 503);
  if (!invoice) return reply({ error: "order_not_found" }, 404);
  if (invoice.paid_at) return reply({ status: "paid" });

  const loadCharge = () => admin.from("protect_pix_charges").select("status,expires_at,created_at,check_lease_until")
    .eq("order_id", order).maybeSingle();

  if (action === "create") {
    const alertsOrg = managedScope
      ? (settings?.data?.credits_enabled === true ? (generalScope ? organization : authorizedOrganization) : null)
      : releaseScope
      ? (Deno.env.get("MONITORIA_PROTECT_PIX_RELEASE_CREDITS_ENABLED") === "true" ? (generalScope ? organization : authorizedOrganization) : null)
      : Deno.env.get("MONITORIA_PROTECT_ALERTS_PREVIEW_ORG")?.trim().toLowerCase();
    if (invoice.purpose === "credits" && alertsOrg !== organization) {
      return reply({ error: "credit_checkout_unavailable" }, 403);
    }
    if (invoice.purpose === "subscription") {
      const existing = await loadCharge();
      if (existing.error) return reply({ error: "charge_unavailable" }, 503);
      if (!existing.data) {
        const { data: ready, error } = await admin.rpc("protect_pix_order_equipment_ready", {
          p_org: organization, p_order: order,
        });
        if (error) return reply({ error: "charge_unavailable" }, 503);
        if (ready !== true) return reply({ status: "equipment_required" });
      }
    }
    const { data: claimed, error } = await admin.rpc("protect_claim_pix_charge", {
      p_order: order, p_org: organization, p_actor: actor,
    });
    if (error?.message === "protect_pix_already_open") return reply({ status: "already_open" });
    if (error) return reply({ error: "charge_unavailable" }, 409);
    if (claimed === true) {
      try {
        const draft = await loadCharge();
        if (draft.error || !draft.data || draft.data.status !== "preparing") throw new Error("charge_unavailable");
        const response = await fetch(bridge + "/cob.php", {
          method: "POST", headers: bankHeaders, redirect: "error", signal: AbortSignal.timeout(12000),
          body: JSON.stringify({
            amount: { original: (invoice.amount_cents / 100).toFixed(2) },
            expiresIn: 1800, displayText: "MonitorIA Protect " + order.replace(/-/g, ""), modalidadeAlteracao: 0,
          }),
        });
        if (!response.ok) throw new Error("provider_response_unconfirmed");
        const charge = readProtectCharge(await response.json(), draft.data.expires_at);
        if (!charge) throw new Error("provider_response_invalid");
        const { data: saved, error: storeError } = await admin.from("protect_pix_charges")
          .update({ status: "pending", txid: charge.txid, copy_code: charge.copyCode, expires_at: charge.expiresAt })
          .eq("order_id", order).eq("status", "preparing").select("order_id").maybeSingle();
        if (storeError || !saved) throw new Error("charge_storage_unconfirmed");
      } catch {
        await admin.from("protect_pix_charges").update({ status: "review", review_reason: "issuance_unconfirmed" })
          .eq("order_id", order).eq("status", "preparing");
        return reply({ status: "review" });
      }
    }
  }

  if (action === "check") {
    try {
      const [outcome] = await reconcile(organization, order);
      if (outcome && outcome !== "pending") return reply({ status: outcome });
    } catch { return reply({ error: "bank_check_unavailable" }, 503); }
  }

  const { data: charge, error } = await loadCharge();
  if (error) return reply({ error: "charge_unavailable" }, 503);
  if (!charge) return reply({ status: "not_started" });
  if (charge.status === "review" || (charge.status === "preparing" && Date.parse(charge.created_at) <= Date.now() - 60_000)) {
    return reply({ status: "review" });
  }
  if (charge.status === "paid" || charge.status === "preparing" || charge.status === "closed_unpaid") return reply({ status: charge.status });
  if (charge.check_lease_until && Date.parse(charge.check_lease_until) > Date.now()) return reply({ status: "checking" });
  return reply({ status: Date.parse(charge.expires_at) <= Date.now() ? "expired" : "pending" });
});
