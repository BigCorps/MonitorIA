import { after, NextRequest, NextResponse } from "next/server";
import { confirmCardOrder } from "@/src/lib/billing/infinitepay-card";

export const runtime = "nodejs";
export const maxDuration = 25;
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const info = body?.data && typeof body.data === "object" ? body.data : body;
  const order = String(info?.order_nsu || "").slice(0,128);
  const txn = String(info?.transaction_nsu || "").slice(0,255);
  const slug = String(info?.invoice_slug || info?.slug || "").slice(0,255);
  const receipt = String(info?.receipt_url || "").slice(0,1000);
  if (!/^monitoria-[0-9a-f-]{36}$/i.test(order)) {
    return NextResponse.json({ success: false, message: "unknown_order" }, { status: 400 });
  }
  // Never trust a webhook as payment proof. Confirm directly with payment_check.
  // Refund/cancellation events require reconciliation; never change entitlements
  // based only on an unauthenticated payload.
  after(async () => {
    try { await confirmCardOrder(order, txn || undefined, slug || undefined, receipt || undefined); }
    catch (error) { console.error("MonitorIA InfinitePay webhook reconciliation failed",
      error instanceof Error ? error.message : "unknown_error"); }
  });
  return NextResponse.json({ success: true, message: null });
}
