import assert from "node:assert/strict";
import test from "node:test";
import { confirmProtectPix } from "../supabase/functions/monitoria-protect-pix/confirmation";

test("Protect Pix trusts the actual bank transfer for the exact charge and amount", () => {
  const txid = "a".repeat(30);
  const payment = { txid, endToEndId: "E" + "a".repeat(31), valor: "49.90", horario: "2026-11-27T15:01:00-03:00" };
  const valid = { status: "CONCLUIDA", txid, pix: [payment] };
  assert.deepEqual(confirmProtectPix({ data: valid }, txid, 4990), { status: "confirmed", paidAt: "2026-11-27T18:01:00.000Z", paymentId: payment.endToEndId });
  assert.equal(confirmProtectPix({ ...valid, status: "ATIVA" }, txid, 4990).status, "pending");
  assert.equal(confirmProtectPix({ ...valid, txid: "b".repeat(30) }, txid, 4990).status, "review");
  assert.equal(confirmProtectPix({ ...valid, pix: [{ ...payment, valor: "9.90" }] }, txid, 4990).status, "review");
  assert.equal(confirmProtectPix({ ...valid, pix: [], valor: { original: "49.90" } }, txid, 4990).status, "review");
  assert.equal(confirmProtectPix({ ...valid, pix: [{ ...payment, horario: "2026-11-27" }] }, txid, 4990).status, "review");
  assert.equal(confirmProtectPix({ ...valid, pix: [{ ...payment, devolucoes: [{}] }] }, txid, 4990).status, "review");
  assert.equal(confirmProtectPix({ ...valid, pix: [payment, payment] }, txid, 4990).status, "review");
});
