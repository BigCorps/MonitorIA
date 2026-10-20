import "server-only";
import { createAdminClient } from "@/src/lib/supabase/admin";

const HANDLE = "bigcorps";
const API = "https://api.checkout.infinitepay.io";
const SITE = "https://monitoria.cam";
export const cardBillingEnabled = () => process.env.MONITORIA_CARD_PAYMENTS_ENABLED === "true";
const headers = () => ({
  "Content-Type": "application/json",
  ...(process.env.INFINITEPAY_CHECKOUT_API_KEY?.trim()
    ? { "X-Api-Key": process.env.INFINITEPAY_CHECKOUT_API_KEY!.trim() } : {}),
});
type CardRow = {
  id: string; invoice_id: string; organization_id: string;
  order_nsu: string; transaction_nsu: string | null; invoice_slug: string | null;
  amount_cents: number; status: string; checkout_url: string | null;
  receipt_url: string | null; expires_at: string; last_checked_at: string | null;
};
const summary = (p: CardRow) => ({
  payment_id: p.id, invoice_id: p.invoice_id, status: p.status,
  amount_cents: p.amount_cents, checkout_url: p.checkout_url,
  receipt_url: p.receipt_url, expires_at: p.expires_at,
});

export async function latestCardForInvoice(invoiceId: string, orgId: string) {
  const { data, error } = await createAdminClient().from("billing_card_payments")
    .select("id,invoice_id,organization_id,order_nsu,transaction_nsu,invoice_slug,amount_cents,status,checkout_url,receipt_url,expires_at,last_checked_at")
    .eq("invoice_id", invoiceId).eq("organization_id", orgId)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error("card_lookup_failed");
  return data as CardRow | null;
}

export async function createCardCheckout(invoiceId: string, orgId: string, actorId: string) {
  if (!cardBillingEnabled()) throw new Error("card_payments_disabled");
  const db = createAdminClient();
  const { data: invoice, error } = await db.from("billing_invoices")
    .select("id,organization_id,invoice_number,status,total_cents")
    .eq("id", invoiceId).eq("organization_id", orgId).maybeSingle();
  if (error || !invoice) throw new Error("invoice_not_found");
  if (!["draft","open","pending_payment"].includes(String(invoice.status)))
    throw new Error("invoice_not_payable");
  const amount = Number(invoice.total_cents);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("invalid_invoice_amount");
  const { data: items, error: itemError } = await db.from("billing_invoice_items")
    .select("item_type").eq("invoice_id", invoiceId);
  if (itemError) throw new Error("invoice_items_unavailable");
  const types = new Set((items ?? []).map(x => String(x.item_type)));
  if (!["vip_contract_base","vip_contract_excess","camera_subscription","camera_upgrade"]
      .some(x => types.has(x)) || types.has("assistant_credit_pack"))
    throw new Error("invoice_type_not_supported");

  // A pending Pix may still be paid externally. Never create competing payment links.
  const { data: pix } = await db.from("billing_pix_payments").select("id")
    .eq("invoice_id", invoiceId).eq("status", "pending")
    .gt("expires_at", new Date().toISOString()).limit(1).maybeSingle();
  if (pix) throw new Error("pending_pix_payment");

  const last = await latestCardForInvoice(invoiceId, orgId);
  if (last && ["confirmed","manual_review","reconciliation_required"].includes(last.status))
    throw new Error("card_payment_needs_review");
  if (last?.status === "pending") {
    if (last.transaction_nsu || new Date(last.expires_at).getTime() > Date.now()) {
      if (!last.checkout_url) throw new Error("checkout_preparing");
      return { ...summary(last), reused: true };
    }
    await db.from("billing_card_payments").update({ status: "expired",
      updated_at: new Date().toISOString() }).eq("id", last.id)
      .eq("status", "pending").is("transaction_nsu", null);
  }

  const expires = new Date(Date.now() + 30 * 60_000).toISOString();
  const order = "monitoria-" + crypto.randomUUID();
  const { data: p, error: insertError } = await db.from("billing_card_payments")
    .insert({ organization_id: orgId, invoice_id: invoiceId, order_nsu: order,
      amount_cents: amount, expires_at: expires, created_by: actorId })
    .select("id").single();
  if (insertError || !p) throw new Error("checkout_preparing");
  const vip = types.has("vip_contract_base") || types.has("vip_contract_excess");
  try {
    const res = await fetch(API + "/links", {
      method: "POST", headers: headers(), cache: "no-store",
      body: JSON.stringify({
        handle: HANDLE, order_nsu: order,
        redirect_url: SITE + "/api/billing/card/return",
        ...(process.env.INFINITEPAY_CHECKOUT_API_KEY?.trim()
          ? { webhook: { url: SITE + "/api/billing/card/webhook",
              events: ["paid", "refunded", "canceled"] } }
          : { webhook_url: SITE + "/api/billing/card/webhook" }),
        items: [{ quantity: 1, price: amount, description:
          "MonitorIA " + (vip ? "VIP" : "Standard") + " - " + invoice.invoice_number }],
        options: { single_payment: true, payment_methods_enabled: ["credit_card"],
          valid_until: expires, require_delivery_address: false },
      }),
      signal: AbortSignal.timeout(12000),
    });
    const result = await res.json().catch(() => null);
    const url = typeof result?.url === "string" ? result.url : "";
    if (!res.ok || !url.startsWith("https://")) throw new Error("provider_checkout_failed");
    const { error: saveError } = await db.from("billing_card_payments")
      .update({ checkout_url: url, updated_at: new Date().toISOString() })
      .eq("id", p.id).eq("status", "pending");
    if (saveError) throw new Error("checkout_save_failed");
    return { payment_id: p.id, invoice_id: invoiceId, status: "pending",
      amount_cents: amount, checkout_url: url, expires_at: expires, reused: false };
  } catch {
    // A cobrança pode ter sido criada no provedor. Bloquear reenvio até conciliar.
    await db.from("billing_card_payments").update({
      status: "reconciliation_required", error_code: "checkout_creation_uncertain",
      updated_at: new Date().toISOString(),
    }).eq("id", p.id).eq("status", "pending");
    throw new Error("provider_checkout_failed");
  }
}

export async function confirmCardOrder(
  order: string, incomingTxn?: string, incomingSlug?: string, receipt?: string,
) {
  if (!/^monitoria-[0-9a-f-]{36}$/i.test(order)) return { status: "not_found" };
  const db = createAdminClient();
  const { data, error } = await db.from("billing_card_payments")
    .select("id,invoice_id,organization_id,order_nsu,transaction_nsu,invoice_slug,amount_cents,status,checkout_url,receipt_url,expires_at,last_checked_at")
    .eq("order_nsu", order).maybeSingle();
  if (error || !data) return { status: "not_found" };
  const p = data as CardRow;
  if (p.status === "confirmed") return { ...summary(p), status: "paid" };
  if (p.status !== "pending") return summary(p);
  if (p.transaction_nsu && incomingTxn && incomingTxn !== p.transaction_nsu) {
    await db.from("billing_card_payments").update({
      status: "reconciliation_required", error_code: "transaction_conflict",
    }).eq("id", p.id).eq("status", "pending");
    return { status: "reconciliation_required" };
  }
  const txn = p.transaction_nsu || incomingTxn;
  const slug = p.invoice_slug || incomingSlug;
  if (!txn || !slug) return summary(p);
  if (incomingTxn || incomingSlug) {
    await db.from("billing_card_payments").update({
      transaction_nsu: txn, invoice_slug: slug,
      receipt_url: receipt?.startsWith("https://") ? receipt.slice(0,1000) : p.receipt_url,
      updated_at: new Date().toISOString(),
    }).eq("id", p.id).eq("status", "pending");
  }
  if (p.last_checked_at && Date.now() - new Date(p.last_checked_at).getTime() < 4000)
    return summary(p);
  await db.from("billing_card_payments").update({ last_checked_at: new Date().toISOString() })
    .eq("id", p.id).eq("status", "pending");

  const res = await fetch(API + "/payment_check", {
    method: "POST", headers: headers(), cache: "no-store",
    body: JSON.stringify({ handle: HANDLE, order_nsu: order,
      transaction_nsu: txn, slug }),
    signal: AbortSignal.timeout(8500),
  });
  const result = await res.json().catch(() => null);
  if (!res.ok || result?.success !== true || result?.paid !== true)
    return summary(p);
  const amount = Number(result.amount);
  const paidAmount = Number(result.paid_amount ?? result.amount);
  const capture = String(result.capture_method || "");
  // Without an API Key InfinitePay may still show Pix despite requesting card.
  // If a client paid a verified Pix through this checkout, never hold the funds
  // without crediting the invoice. Store the real capture method for reconciliation.
  const acceptedMethod = capture === "credit_card" || capture === "pix";
  if (amount !== p.amount_cents || !acceptedMethod
    || !Number.isFinite(paidAmount) || paidAmount < amount) {
    await db.from("billing_card_payments").update({
      status: "manual_review", error_code: !acceptedMethod
        ? "capture_method_mismatch" : "amount_mismatch",
      provider_last_response: { amount, paidAmount, capture },
    }).eq("id", p.id).eq("status", "pending");
    return { status: "manual_review", invoice_id: p.invoice_id };
  }
  const { data: applied, error: applyError } = await db.rpc(
    "apply_confirmed_monitoria_card_payment", {
      p_payment_id: p.id, p_order_nsu: order, p_paid_amount_cents: amount,
      p_provider_status: "paid",
      p_provider_payload: { amount, paid_amount: paidAmount, capture_method: capture,
        installments: result.installments ?? null, transaction_nsu: txn },
      p_confirmed_at: new Date().toISOString(),
    });
  if (applyError) {
    if (applyError.message.includes("invoice_already_paid")) {
      await db.from("billing_card_payments").update({
        status: "reconciliation_required", error_code: "invoice_already_paid",
      }).eq("id", p.id).eq("status", "pending");
      return { status: "reconciliation_required" };
    }
    throw new Error("card_settlement_failed");
  }
  if (applied?.success !== true) return { status: "manual_review" };
  await db.from("billing_card_payments").update({
    capture_method: capture, installments: Number(result.installments ?? 1),
    updated_at: new Date().toISOString(),
  }).eq("id", p.id);
  if (applied.vipContractId) {
    // Existing billing cron also retries VIP activation after a temporary error.
    await db.rpc("activate_paid_vip_contract_v1", {
      p_contract_id: applied.vipContractId, p_actor_user_id: null,
    });
  }
  return { status: "paid", invoice_id: p.invoice_id,
    vip: Boolean(applied.vipContractId), duplicate: applied.duplicate === true };
}

export async function reconcilePendingCardPayments() {
  if (!cardBillingEnabled()) return { scanned: 0, paid: 0 };
  const db = createAdminClient();
  const { data, error } = await db.from("billing_card_payments")
    .select("order_nsu").eq("status", "pending")
    .not("transaction_nsu", "is", null).not("invoice_slug", "is", null)
    .order("last_checked_at", { ascending: true, nullsFirst: true }).limit(6);
  if (error) throw new Error("card_reconciliation_query_failed");
  const results = await Promise.allSettled(
    (data ?? []).map(p => confirmCardOrder(String(p.order_nsu))),
  );
  return { scanned: results.length,
    paid: results.filter(x => x.status === "fulfilled" && x.value.status === "paid").length };
}
