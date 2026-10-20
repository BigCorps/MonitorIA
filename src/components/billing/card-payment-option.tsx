"use client";

import { useCallback, useEffect, useState } from "react";
import styles from "./card-payment-option.module.css";

type CardStatus = "not_started" | "pending" | "paid" | "confirmed" | "manual_review" |
  "reconciliation_required" | "expired" | "failed" | "cancelled";
type CardResponse = {
  success?: boolean; status?: CardStatus; error?: string;
  checkout_url?: string | null; expires_at?: string | null;
};
type Props = {
  invoiceId: string;
  invoiceStatus: string;
  canManage: boolean;
  vip?: boolean;
};

const errors: Record<string, string> = {
  pending_pix_payment: "Esta fatura já tem um Pix válido. Para evitar duas cobranças, pague pelo Pix ou tente o cartão após a expiração dele.",
  checkout_preparing: "O checkout está sendo preparado. Atualize a página para tentar novamente.",
  card_payment_needs_review: "Há uma cobrança de cartão que precisa de conciliação. Entre em contato com o suporte antes de tentar pagar novamente.",
  invoice_not_payable: "Esta fatura não está disponível para pagamento.",
  provider_checkout_failed: "Não foi possível criar o link do cartão. Confira seu pagamento antes de tentar novamente.",
};
const pendingStates = new Set(["pending"]);
export function CardPaymentOption({ invoiceId, invoiceStatus, canManage, vip = false }: Props) {
  const [status, setStatus] = useState<CardStatus>(
    invoiceStatus === "paid" ? "paid" : "not_started",
  );
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const check = useCallback(async () => {
    try {
      const response = await fetch("/api/billing/card?invoice_id=" + encodeURIComponent(invoiceId),
        { cache: "no-store" });
      const data = (await response.json()) as CardResponse;
      if (!response.ok) return;
      if (data.status) setStatus(data.status);
      if (typeof data.checkout_url === "string") setUrl(data.checkout_url);
      if (data.status === "paid") {
        setMessage("Pagamento aprovado. Sua fatura foi quitada e os serviços estão sendo ativados.");
      }
    } catch {
      // An isolated poll error must not interrupt an external checkout.
    }
  }, [invoiceId]);

  useEffect(() => {
    if (invoiceStatus === "paid") { setStatus("paid"); return; }
    void check();
  }, [invoiceId, invoiceStatus, check]);

  useEffect(() => {
    if (!pendingStates.has(status)) return;
    const timer = window.setInterval(() => void check(), 7000);
    return () => window.clearInterval(timer);
  }, [status, check]);

  async function start() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/billing/card", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", invoice_id: invoiceId }),
      });
      const data = (await response.json()) as CardResponse;
      if (!response.ok || !data.checkout_url)
        throw new Error(data.error || "provider_checkout_failed");
      setStatus("pending");
      setUrl(data.checkout_url);
      window.location.assign(data.checkout_url);
    } catch (error) {
      const code = error instanceof Error ? error.message : "provider_checkout_failed";
      setMessage(errors[code] || "Não foi possível abrir o cartão. Atualize a página ou fale com o suporte.");
    } finally {
      setBusy(false);
    }
  }
  async function verify() {
    setBusy(true);
    try {
      const response = await fetch("/api/billing/card", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "check", invoice_id: invoiceId }),
      });
      const result = (await response.json()) as CardResponse;
      if (response.ok && result.status) setStatus(result.status);
      if (result.status === "paid")
        setMessage("Pagamento confirmado! Atualize a página para ver seu plano ativo.");
      else setMessage("Ainda não há confirmação. Se já pagou, aguarde a conciliação.");
    } catch {
      setMessage("Não foi possível consultar a confirmação agora.");
    } finally {
      setBusy(false);
    }
  }
  const paid = status === "paid" || status === "confirmed" || invoiceStatus === "paid";
  const blocked = status === "manual_review" || status === "reconciliation_required";
  return (
    <section className={styles.card} data-vip={vip} aria-label="Pagar plano MonitorIA com cartão">
      <div className={styles.header}>
        <div><strong>Cartão de crédito · InfinitePay</strong>
          <p>Pagamento único da fatura, sem cobrança automática. Recebimento pela BigCorps.</p>
        </div>
        <span aria-hidden="true">💳</span>
      </div>
      {paid ? (
        <p className={styles.success}>Pagamento confirmado. Seu plano está sendo ativado.</p>
      ) : blocked ? (
        <p className={styles.warning}>Este pagamento está em análise. Não gere outra cobrança; procure o suporte.</p>
      ) : (
        <div className={styles.actions}>
          {status === "pending" && url ? (
            <a className={styles.primary} href={url} rel="noopener noreferrer">
              Retomar pagamento no cartão
            </a>
          ) : (
            <button className={styles.primary} onClick={() => void start()}
              disabled={!canManage || busy} type="button">
              {busy ? "Abrindo checkout..." : "Pagar com cartão de crédito"}
            </button>
          )}
          {status === "pending" ? (
            <button className={styles.secondary} onClick={() => void verify()}
              disabled={busy} type="button">Já paguei · verificar</button>
          ) : null}
        </div>
      )}
      {message ? <p className={styles.message} role="status">{message}</p> : null}
      {!canManage ? <small>Somente proprietários e administradores podem contratar planos.</small> : null}
      <small>O pagamento é realizado na página segura da InfinitePay. O valor desta fatura não inclui taxas adicionais da MonitorIA.</small>
    </section>
  );
}
