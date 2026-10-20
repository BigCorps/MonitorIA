import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { confirmCardOrder } from "@/src/lib/billing/infinitepay-card";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const order = String(q.get("order_nsu") || "").slice(0,128);
  const transaction = String(q.get("transaction_nsu") || q.get("transaction_id") || "").slice(0,255);
  const slug = String(q.get("slug") || q.get("invoice_slug") || "").slice(0,255);
  const receipt = String(q.get("receipt_url") || "").slice(0,1000);
  if (!/^monitoria-[0-9a-f-]{36}$/i.test(order))
    return NextResponse.redirect("https://monitoria.cam/dashboard/billing?error=Pagamento+nao+identificado",303);
  const db = createAdminClient();
  const { data: p } = await db.from("billing_card_payments")
    .select("invoice_id").eq("order_nsu",order).maybeSingle();
  if (!p) return NextResponse.redirect("https://monitoria.cam/dashboard/billing",303);
  const { data: vip } = await db.from("vip_contracts")
    .select("id").eq("invoice_id",p.invoice_id).limit(1).maybeSingle();
  let state = "processando";
  try {
    const checked = await confirmCardOrder(order, transaction, slug, receipt);
    if (checked.status === "paid") state = "confirmado";
    else if (["manual_review","reconciliation_required"].includes(checked.status)) state = "revisao";
  } catch {
    // The recurring reconciliation task is responsible for later retries.
  }
  const dest = vip
    ? "https://vip.monitoria.cam/vip/closing"
    : "https://monitoria.cam/dashboard/billing?invoice=" + encodeURIComponent(p.invoice_id);
  const join = dest.includes("?") ? "&" : "?";
  return NextResponse.redirect(dest + join + "pagamento=" + state,303);
}
