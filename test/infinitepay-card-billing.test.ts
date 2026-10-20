import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(process.cwd(),path),"utf8");

test("InfinitePay $bigcorps uses the shared hosted checkout without an API Key", () => {
  const impl = read("src/lib/billing/infinitepay-card.ts");
  assert.match(impl, /const HANDLE = "bigcorps"/);
  assert.match(impl, /MONITORIA_CARD_PAYMENTS_ENABLED/);
  assert.match(impl, /checkout\.bigcorps\.com\.br\/redirect\.html/);
  assert.match(impl, /payment_method: "credit"/);
  assert.match(impl, /app: "monitoria"/);
  assert.match(impl, /result_url: SITE \+ "\/api\/billing\/card\/return"/);
  assert.doesNotMatch(impl, /INFINITEPAY_CHECKOUT_API_KEY/);
  assert.doesNotMatch(impl, /API \+ "\/links"/);
  assert.match(impl, /payment_check/);
  assert.match(impl, /capture === "credit_card" \|\| capture === "pix"/);
  assert.match(impl, /amount !== p\.amount_cents/);
  assert.match(impl, /apply_confirmed_monitoria_card_payment/);
});

test("card checkout is offered for Standard and VIP without removing Pix", () => {
  const std = read("app/dashboard/billing/page.tsx");
  const vip = read("app/vip/closing/page.tsx");
  assert.match(std, /CardPaymentOption/);
  assert.match(std, /PixPaymentPanel/);
  assert.match(vip, /CardPaymentOption/);
  assert.match(vip, /VipPaymentPanel/);
});

test("schema isolates card ledger and preserves native VIP card reference", () => {
  const base = read("supabase/migrations/20261020150000_monitoria_infinitepay_card_billing.sql");
  const gate = read("supabase/migrations/20261020150100_monitoria_vip_card_activation.sql");
  const mutuallyExclusive = read("supabase/migrations/20261020150200_monitoria_card_pix_exclusion.sql");
  assert.match(base, /create table if not exists public\.billing_card_payments/);
  assert.match(base, /billing_card_one_pending_per_invoice/);
  assert.match(base, /enable row level security/);
  assert.match(base, /add column if not exists card_payment_id/);
  assert.match(base, /apply_confirmed_monitoria_card_vip_payment/);
  assert.match(gate, /v_contract\.card_payment_id/);
  assert.match(gate, /vip_card_payment_not_confirmed/);
  assert.match(mutuallyExclusive, /card_payment_in_progress/);
  assert.doesNotMatch(base, /insert into public\.billing_pix_payments/);
});

test("scheduled card checks coexist with the existing billing cron", () => {
  const cron = read("app/api/cron/billing/route.ts");
  assert.match(cron, /reconcilePendingCardPayments/);
  assert.match(cron, /monitoria-process-billing/);
});
