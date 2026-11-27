import { createClient } from "npm:@supabase/supabase-js@2.110.9";
import { confirmProtectPix, protectBankTxid } from "./confirmation.ts";

const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const bankKey = Deno.env.get("BANCO_INTER_API_KEY") ?? "";
const bridge = (Deno.env.get("BANCO_INTER_BRIDGE_BASE_URL") ?? "https://inter.btsolucao.com.br").replace(/\/$/, "");
const admin = createClient(Deno.env.get("SUPABASE_URL") ?? "", key, {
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
  if (!key || !incoming || incoming.length > 4096) return false;
  const left = await digest(incoming);
  const right = await digest("Bearer " + key);
  return left.reduce((diff, value, i) => diff | (value ^ right[i]), 0) === 0;
}

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  if (!(await isServiceCaller(request))) return reply({ error: "forbidden" }, 403);
  if (!bankKey || Deno.env.get("MONITORIA_PROTECT_PIX_ENABLED") !== "true") return reply({ error: "protect_pix_disabled" }, 503);

  const payload = await request.json().catch(() => null);
  if (!payload || ![payload.order, payload.organization, payload.actor].every(value => typeof value === "string" && uuid.test(value))
      || !["create", "check"].includes(payload.action)) return reply({ error: "invalid_request" }, 400);

  const { order, organization, actor, action } = payload;
  const { data: member, error: memberError } = await admin.from("organization_members")
    .select("role").eq("organization_id", organization).eq("user_id", actor).maybeSingle();
  if (memberError || !member || !["owner", "admin"].includes(member.role)) return reply({ error: "forbidden" }, 403);
  const { data: invoice, error: orderError } = await admin.from("protect_orders")
    .select("amount_cents,paid_at,purpose").eq("id", order).eq("organization_id", organization).maybeSingle();
  if (orderError) return reply({ error: "order_unavailable" }, 503);
  if (!invoice) return reply({ error: "order_not_found" }, 404);
  if (invoice.paid_at) return reply({ status: "paid" });

  const loadCharge = () => admin.from("protect_pix_charges").select("status,txid,copy_code,expires_at")
    .eq("order_id", order).maybeSingle();

  if (action === "create") {
    if (invoice.purpose === "credits" && Deno.env.get("MONITORIA_PROTECT_ALERTS_PREVIEW_ORG") !== organization) {
      return reply({ error: "credit_checkout_unavailable" }, 403);
    }
    const { data: claimed, error } = await admin.rpc("protect_claim_pix_charge", {
      p_order: order, p_org: organization, p_actor: actor,
    });
    if (error) return reply({ error: "charge_unavailable" }, 409);
    if (claimed === true) {
      try {
        const response = await fetch(bridge + "/cob.php", {
          method: "POST", headers: bankHeaders, redirect: "error", signal: AbortSignal.timeout(12000),
          body: JSON.stringify({
            amount: { original: (invoice.amount_cents / 100).toFixed(2) },
            expiresIn: 1800, displayText: "MonitorIA Protect " + order.replace(/-/g, ""), modalidadeAlteracao: 0,
          }),
        });
        if (!response.ok) throw new Error("provider_rejected");
        const charge = await response.json();
        if (typeof charge.txid !== "string" || !protectBankTxid.test(charge.txid) ||
            typeof charge.pixCopiaECola !== "string" || charge.pixCopiaECola.length < 1 || charge.pixCopiaECola.length > 4096) {
          throw new Error("provider_response_invalid");
        }
        const { error: storeError } = await admin.from("protect_pix_charges")
          .update({ status: "pending", txid: charge.txid, copy_code: charge.pixCopiaECola })
          .eq("order_id", order).eq("status", "preparing");
        if (storeError) throw storeError;
      } catch {
        await admin.from("protect_pix_charges").update({ status: "review" }).eq("order_id", order).eq("status", "preparing");
        return reply({ status: "review" });
      }
    }
  }

  const { data: charge, error: chargeError } = await loadCharge();
  if (chargeError) return reply({ error: "charge_unavailable" }, 503);
  if (!charge) return reply({ status: "not_started" });
  if (charge.status === "review" || (charge.status === "preparing" && Date.parse(charge.expires_at) <= Date.now())) {
    return reply({ status: "review" });
  }
  if (charge.status === "preparing") return reply({ status: "preparing" });

  if (action === "check") {
    try {
      if (!charge.txid || !protectBankTxid.test(charge.txid)) return reply({ status: "review" });
      const response = await fetch(bridge + "/get.php?txid=" + encodeURIComponent(charge.txid), {
        headers: bankHeaders, redirect: "error", signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) return reply({ error: "bank_check_unavailable" }, 503);
      const confirmation = confirmProtectPix(await response.json(), charge.txid, invoice.amount_cents);
      if (confirmation.status === "confirmed") {
        const { error } = await admin.rpc(invoice.purpose === "credits" ? "protect_apply_credit_payment" : "protect_apply_confirmed_payment", {
          p_order: order, p_provider: "pix", p_payment_id: confirmation.paymentId,
          p_amount_cents: invoice.amount_cents, p_paid_at: confirmation.paidAt,
        });
        if (error) {
          const needsReview = error.code === "23505" || (error.code === "P0001" && [
            "protect_site_no_longer_available", "protect_payment_mismatch", "protect_invalid_payment",
            "protect_payment_predates_order", "protect_order_lines_mismatch", "protect_order_already_paid",
          ].includes(error.message));
          if (!needsReview) return reply({ error: "activation_unavailable" }, 503);
          await admin.from("protect_pix_charges").update({ status: "review" }).eq("order_id", order);
          return reply({ status: "review" });
        }
        return reply({ status: "paid" });
      }
      if (confirmation.status === "review") {
        await admin.from("protect_pix_charges").update({ status: "review" }).eq("order_id", order);
        return reply({ status: "review" });
      }
    } catch {
      return reply({ error: "bank_check_unavailable" }, 503);
    }
  }

  return Date.parse(charge.expires_at) <= Date.now()
    ? reply({ status: "expired" })
    : reply({ status: "pending", copy_code: charge.copy_code, expires_at: charge.expires_at });
});
