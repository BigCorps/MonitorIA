// @ts-ignore Deno requires the extension; Next typechecks this helper through its Node test.
import { bankResponseData, normalizeBankStatus, PAID_BANK_STATUSES } from "../_shared/pix.ts";

export const protectBankTxid = /^[a-zA-Z0-9]{26,35}$/;

type Confirmation = { status: "pending" | "review" } | { status: "confirmed"; paidAt: string; paymentId: string };

export function confirmProtectPix(response: unknown, txid: string, amountCents: number): Confirmation {
  const data = bankResponseData(response);
  const status = normalizeBankStatus(data.status ?? data.situacao ?? data.state);
  if (!PAID_BANK_STATUSES.has(status)) return { status: "pending" };
  if (data.txid !== txid || !Array.isArray(data.pix) || data.pix.length !== 1) return { status: "review" };
  const payment = data.pix[0];
  if (!payment || typeof payment !== "object" || payment.txid !== txid ||
      typeof payment.endToEndId !== "string" || !/^E[A-Za-z0-9]{31}$/.test(payment.endToEndId) ||
      (payment.devolucoes != null && (!Array.isArray(payment.devolucoes) || payment.devolucoes.length > 0)) ||
      typeof payment.valor !== "string" || !/^\d{1,8}\.\d{2}$/.test(payment.valor)) return { status: "review" };
  const confirmedCents = Number(payment.valor.replace(".", ""));
  const paidAt = typeof payment.horario === "string" && /(?:Z|[+-]\d{2}:\d{2})$/.test(payment.horario)
    ? Date.parse(payment.horario) : NaN;
  return confirmedCents === amountCents && Number.isFinite(paidAt)
    ? { status: "confirmed", paidAt: new Date(paidAt).toISOString(), paymentId: payment.endToEndId } : { status: "review" };
}
