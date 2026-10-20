import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { createAdminClient } from "@/src/lib/supabase/admin";
import {
  cardBillingEnabled, confirmCardOrder, createCardCheckout, latestCardForInvoice,
} from "@/src/lib/billing/infinitepay-card";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;
const uuid = (s: unknown) => typeof s === "string"
  && /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(s) ? s : null;
const out = (data: Record<string, unknown>, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

async function access(invoiceId: string) {
  const user = await getAuthenticatedUser();
  if (!user) return null;
  const org = await getCurrentOrganization(user.id);
  if (!org || !["owner","admin"].includes(org.role)) return null;
  const { data } = await createAdminClient().from("billing_invoices")
    .select("id,organization_id,status").eq("id", invoiceId)
    .eq("organization_id", org.id).maybeSingle();
  if (!data) return null;
  return { actorId: user.id, orgId: org.id, invoice: data };
}

export async function POST(request: NextRequest) {
  if (!cardBillingEnabled()) return out({ error: "card_payments_disabled" }, 503);
  const body = await request.json().catch(() => ({}));
  const invoiceId = uuid(body?.invoice_id);
  if (!invoiceId) return out({ error: "invalid_invoice" }, 400);
  const ctx = await access(invoiceId);
  if (!ctx) return out({ error: "forbidden" }, 403);
  try {
    if (body.action === "create") {
      const created = await createCardCheckout(invoiceId, ctx.orgId, ctx.actorId);
      return out({ success: true, ...created });
    }
    if (body.action === "check") {
      const payment = await latestCardForInvoice(invoiceId, ctx.orgId);
      if (!payment) return out({ success: true, status: "not_started" });
      const result = await confirmCardOrder(payment.order_nsu);
      return out({ success: true, ...result });
    }
    return out({ error: "invalid_action" }, 400);
  } catch (error) {
    const code = error instanceof Error ? error.message : "unknown_error";
    const expected = ["pending_pix_payment","checkout_preparing","card_payment_needs_review",
      "invoice_not_payable","invoice_type_not_supported","invoice_already_paid"];
    return out({ success: false, error: expected.includes(code) ? code : "card_provider_error" },
      expected.includes(code) ? 409 : 502);
  }
}

export async function GET(request: NextRequest) {
  if (!cardBillingEnabled()) return out({ error: "card_payments_disabled" }, 503);
  const invoiceId = uuid(request.nextUrl.searchParams.get("invoice_id"));
  if (!invoiceId) return out({ error: "invalid_invoice" }, 400);
  const ctx = await access(invoiceId);
  if (!ctx) return out({ error: "forbidden" }, 403);
  const payment = await latestCardForInvoice(invoiceId, ctx.orgId);
  if (!payment) return out({ success: true, status: "not_started" });
  try {
    if (payment.status === "pending" && payment.transaction_nsu && payment.invoice_slug) {
      const checked = await confirmCardOrder(payment.order_nsu);
      return out({ success: true, ...checked });
    }
    return out({ success: true, payment_id: payment.id, invoice_id: payment.invoice_id,
      status: payment.status === "confirmed" ? "paid" : payment.status, checkout_url: payment.checkout_url,
      expires_at: payment.expires_at, amount_cents: payment.amount_cents });
  } catch {
    return out({ success: true, status: payment.status, payment_id: payment.id });
  }
}
