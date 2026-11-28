import assert from "node:assert/strict";
import test from "node:test";
import { reconcileProtectCharge } from "../supabase/functions/monitoria-protect-pix/reconcile";
import { protectPixPreviewOrganization } from "../src/protect/payments";
import { confirmProtectPix, readProtectCharge } from "../supabase/functions/monitoria-protect-pix/confirmation";

test("Protect Pix trusts the actual bank transfer for the exact charge and amount", () => {
  const txid = "a".repeat(30);
  const payment = { txid, endToEndId: "E" + "a".repeat(31), valor: "49.90", horario: "2026-11-27T15:01:00-03:00" };
  const valid = { status: "CONCLUIDA", txid, pix: [payment] };
  assert.deepEqual(confirmProtectPix({ data: valid }, txid, 4990), { status: "confirmed", paidAt: "2026-11-27T18:01:00.000Z", paymentId: payment.endToEndId });
  assert.equal(confirmProtectPix({ ...valid, status: "ATIVA" }, txid, 4990).status, "pending");
  assert.equal(confirmProtectPix({ status: "REMOVIDA_PELO_PSP", txid, pix: [] }, txid, 4990).status, "closed_unpaid");
  assert.equal(confirmProtectPix({ ...valid, status: "REMOVIDA_PELO_PSP" }, txid, 4990).status, "review");
  assert.equal(confirmProtectPix({ ...valid, txid: "b".repeat(30) }, txid, 4990).status, "review");
  assert.equal(confirmProtectPix({ ...valid, pix: [{ ...payment, valor: "9.90" }] }, txid, 4990).status, "review");
  assert.equal(confirmProtectPix({ ...valid, pix: [], valor: { original: "49.90" } }, txid, 4990).status, "review");
  assert.equal(confirmProtectPix({ ...valid, pix: [{ ...payment, horario: "2026-11-27" }] }, txid, 4990).status, "review");
  assert.equal(confirmProtectPix({ ...valid, pix: [{ ...payment, devolucoes: [{}] }] }, txid, 4990).status, "review");
  assert.equal(confirmProtectPix({ ...valid, pix: [payment, payment] }, txid, 4990).status, "review");
});

test("Pix preview scopes checkout to an explicitly authorized organization", () => {
  const org = "1cb0d906-83af-45b4-9763-38e4cc01cf4e";
  const env = { MONITORIA_PROTECT_COMMERCIAL_PREVIEW: "true", MONITORIA_PROTECT_PIX_PREVIEW: "true" };
  assert.equal(protectPixPreviewOrganization(env), null);
  assert.equal(protectPixPreviewOrganization({ ...env, MONITORIA_PROTECT_PIX_PREVIEW_ORG: org, VERCEL_ENV: "production" }), null);
  assert.equal(protectPixPreviewOrganization({ ...env, MONITORIA_PROTECT_PIX_PREVIEW_ORG: org, VERCEL_ENV: "preview" }), org);
});

test("Pix persists the exact bank charge but never extends its visible payment deadline", () => {
  const txid = "a".repeat(30);
  const pixCopiaECola = "000201" + "A".repeat(94);
  const deadline = "2026-11-27T18:30:00.000Z";
  const base = { txid, pixCopiaECola, calendario: { criacao: "2026-11-27T15:00:00-03:00", expiracao: 600 } };
  assert.deepEqual(readProtectCharge({ data: base }, deadline), { txid, copyCode: pixCopiaECola, expiresAt: "2026-11-27T18:10:00.000Z" });
  assert.equal(readProtectCharge({ ...base, calendario: { ...base.calendario, expiracao: 86400 } }, deadline)?.expiresAt, deadline);
  assert.equal(readProtectCharge({ ...base, pixCopiaECola: "incomplete" }, deadline), null);
});

test("Pix worker reads only the leased charge and holds unexpected bank evidence for review", async () => {
  const txid = "a".repeat(30);
  const payment = { txid, endToEndId: "E" + "a".repeat(31), valor: "49.90", horario: "2026-11-27T15:01:00-03:00" };
  const claim = { order_id: "order", txid, amount_cents: 4990, check_token: "lease" };
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const ports = { readBank: async (read: string) => {
    assert.equal(read, txid); return { status: "CONCLUIDA", txid, pix: [payment] };
  }, rpc: async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args }); return { data: true, error: null };
  } };
  assert.equal(await reconcileProtectCharge(claim, "org", ports), "paid");
  assert.deepEqual(calls.splice(0), [{ name: "protect_settle_verified_pix", args: {
    p_org: "org", p_order: "order", p_token: "lease", p_txid: txid, p_amount_cents: 4990, p_payment_id: payment.endToEndId,
    p_paid_at: "2026-11-27T18:01:00.000Z",
  } }]);
  assert.equal(await reconcileProtectCharge(claim, "org", {
    ...ports, readBank: async () => ({ status: "CONCLUIDA", txid, pix: [{ ...payment, valor: "9.90" }] }),
  }), "review");
  assert.equal(calls.pop()?.args.p_result, "bank_mismatch");
  assert.equal(await reconcileProtectCharge(claim, "org", { ...ports, readBank: async () => ({ unexpected: true }) }), "unavailable");
  assert.equal(calls.pop()?.args.p_result, "bank_unavailable");
});
