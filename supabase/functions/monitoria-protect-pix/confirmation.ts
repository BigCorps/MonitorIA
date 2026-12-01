// @ts-ignore Deno requires the extension; Next typechecks this helper through its Node test.
import { bankResponseData, normalizeBankStatus, PAID_BANK_STATUSES } from "../_shared/pix.ts";

export const protectBankTxid = /^[a-zA-Z0-9]{26,35}$/;

type Confirmation = { status: "pending" } | { status: "review" } | { status: "unavailable" } | { status: "closed_unpaid" }
  | { status: "confirmed"; paidAt: string; paymentId: string };
const unpaidStatuses = new Set(["ATIVA", "PENDENTE"]);
const closedStatuses = new Set(["REMOVIDA_PELO_USUARIO_RECEBEDOR", "REMOVIDA_PELO_PSP", "EXPIRADA"]);

export function confirmProtectPix(response: unknown, txid: string, amountCents: number, observedAt = new Date()): Confirmation {
  const data = bankResponseData(response);
  const status = normalizeBankStatus(data.status ?? data.situacao ?? data.state);
  if (closedStatuses.has(status)) {
    if (data.txid !== txid || (data.pix != null && (!Array.isArray(data.pix) || data.pix.length > 0))) return { status: "review" };
    return { status: "closed_unpaid" };
  }
  if (!PAID_BANK_STATUSES.has(status)) {
    if (!unpaidStatuses.has(status)) return { status: "unavailable" };
    return data.txid === txid ? { status: "pending" } : { status: "review" };
  }
  // The authenticated Inter bridge can return a compact completed charge.
  // Accept only the terminal status, exact fixed amount and unique charge txid.
  // Never fall back when detailed evidence is present but malformed.
  if (data.txid === txid && protectBankTxid.test(txid) && status === "CONCLUIDA" &&
      !Object.prototype.hasOwnProperty.call(data, "pix") &&
      (data.devolucoes == null || (Array.isArray(data.devolucoes) && data.devolucoes.length === 0)) &&
      typeof data.valor === "string" && /^\d{1,8}\.\d{2}$/.test(data.valor) &&
      Number(data.valor.replace(".", "")) === amountCents && Number.isFinite(observedAt.getTime())) {
    // This is the charge reference, not an EndToEndId. Use verification time,
    // not an invented transfer timestamp.
    return { status: "confirmed", paidAt: observedAt.toISOString(), paymentId: "inter-txid:" + txid };
  }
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


export function readProtectCharge(response: unknown, deadline: string) {
  const data = bankResponseData(response);
  if (typeof data.txid !== "string" || !protectBankTxid.test(data.txid) ||
      typeof data.pixCopiaECola !== "string" || !/^[ -~]{40,4096}$/.test(data.pixCopiaECola)) return null;
  const maxExpiry = Date.parse(deadline);
  if (!Number.isFinite(maxExpiry)) return null;
  const calendar = data.calendario as { criacao?: unknown; expiracao?: unknown } | undefined;
  const starts = typeof calendar?.criacao === "string" && /(?:Z|[+-]\d{2}:\d{2})$/.test(calendar.criacao)
    ? Date.parse(calendar.criacao) : NaN;
  const seconds = calendar?.expiracao;
  const expiry = typeof seconds === "number" && Number.isInteger(seconds) && seconds > 0 && Number.isFinite(starts)
    ? Math.min(maxExpiry, starts + seconds * 1000) : maxExpiry;
  return { txid: data.txid, copyCode: data.pixCopiaECola, expiresAt: new Date(expiry).toISOString() };
}
