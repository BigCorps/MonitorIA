"use client";

import { useEffect, useState } from "react";
import { browserPushController, pushSupported, readPushContext } from "@/src/avisos/push-browser";
import { PushClientError, type PushContext, type PushState } from "@/src/avisos/push-types";
import styles from "./avisos.module.css";

/** Only customer-facing choices belong here. Device/provider diagnostics stay server-side. */
export function AvisosPushPanel() {
  const [config, setConfig] = useState<PushContext | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [state, setState] = useState<PushState>({
    phase: "idle", permission: "default", optedIn: false, subscriptionId: null, identityConfirmed: false,
  });
  useEffect(() => {
    let mounted = true;
    const controller = browserPushController();
    setSupported(pushSupported());
    setState(controller.snapshot);
    const unsubscribe = controller.subscribe(() => { if (mounted) setState(controller.snapshot); });
    void readPushContext().then(value => { if (mounted) setConfig(value); })
      .catch(() => { if (mounted) setConfig(null); });
    return () => { mounted = false; unsubscribe(); };
  }, []);

  const run = async (operation: () => Promise<void>, revocation = false) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await operation(); if (revocation) setConsent(false); }
    catch (reason) {
      if (reason instanceof Error && reason.message === "push_coordination_unavailable") {
        setError("Para ativar as notificações, use um navegador atualizado.");
      } else if (reason instanceof Error && reason.message === "push_subscription_pending") {
        setError("Seu navegador já autorizou. Ainda estamos concluindo a inscrição neste aparelho. Toque em Concluir ativação novamente.");
      } else if (reason instanceof Error && reason.message === "push_consent_missing") {
        setError("Para continuar, atualize a página e autorize novamente as notificações deste aparelho.");
      } else if (reason instanceof Error && ["push_reload_required","push_context_replaced","push_sdk_timeout"].includes(reason.message)) {
        setError("Não foi possível concluir. Atualize a página e tente novamente.");
      } else if (reason instanceof PushClientError && ["push_confirmation_pending","push_confirmation_unavailable","push_not_confirmed"].includes(reason.code)) {
        setError("A permissão foi concedida, mas ainda não conseguimos confirmar este aparelho. Aguarde alguns segundos e toque novamente em Concluir ativação.");
      } else if (reason instanceof PushClientError && reason.code === "push_provider_configuration_unavailable") {
        setError("A autorização foi aceita, mas a conexão para concluir a ativação está temporariamente indisponível. Tente novamente mais tarde.");
      } else if (reason instanceof PushClientError && ["push_identity_mismatch","push_context_changed","push_context_missing"].includes(reason.code)) {
        setError("Sua sessão mudou. Atualize a página e tente concluir a ativação novamente.");
      } else {
        setError(revocation
          ? "Não foi possível concluir o cancelamento. Bloqueie também as notificações nas configurações do aparelho."
          : "Não foi possível concluir a ativação agora. Aguarde alguns segundos e tente novamente.");
      }
    } finally { setBusy(false); }
  };

  const available = config?.registrationEnabled === true;
  const verified = state.phase === "verified" && state.optedIn && state.identityConfirmed;
  const hasDevice = verified || state.phase === "revoked" || state.phase === "revalidation_pending";
  // When the feature is not available, hide its entire setup panel rather than
  // showing consumers disabled checklists, service names or technical diagnostics.
  if (!available && !hasDevice) return null;

  const blocked = state.permission === "denied" || state.permission === "unsupported";
  const preparing = ["idle","revoked","unavailable"].includes(state.phase);
  const needsPermission = state.phase === "permission_required";
  const needsConfirmation = ["confirmation_required","revalidation_pending"].includes(state.phase);
  return <section className={styles.card} aria-labelledby="avisos-device-title">
    <span className={styles.eyebrow}>NO SEU APARELHO</span>
    <h2 id="avisos-device-title">Notificações neste aparelho</h2>
    <p>Escolha se deseja receber avisos aqui. Você pode mudar essa preferência a qualquer momento.</p>
    {verified ? <p className={styles.status} role="status">Notificações permitidas neste aparelho.</p> : null}
    {!config?.deliveryEnabled
      ? <p className={styles.hint}>O recebimento automático ainda não está disponível. Suas preferências ficam salvas para quando o serviço for liberado.</p>
      : null}
    {available && supported === false
      ? <p>Este navegador não permite notificações. No iPhone ou iPad, adicione o MonitorIA à tela inicial e abra por lá.</p>
      : null}
    {available && blocked && state.permission === "denied"
      ? <p>As notificações estão bloqueadas no navegador. Para receber avisos, permita-as nas configurações do aparelho.</p>
      : null}
    {available && preparing && supported === true && !verified ? <>
      <label className={styles.consent}>
        <input type="checkbox" checked={consent} disabled={busy} onChange={event => setConsent(event.target.checked)}/>
        <span>Quero receber notificações neste aparelho. Autorizo o uso dos identificadores necessários pelo serviço de entrega e posso desativar quando quiser.</span>
      </label>
      <div className={styles.actions}>
        <button type="button" disabled={!consent || busy}
          onClick={() => void run(() => browserPushController().prepare(consent))}>
          Ativar neste aparelho
        </button>
      </div>
    </> : null}
    {available && needsPermission && supported === true ? <div className={styles.actions}>
      <button type="button" disabled={busy || blocked}
        onClick={() => void run(() => browserPushController().requestPermission())}>
        Permitir notificações
      </button>
    </div> : null}
    {available && needsConfirmation && supported === true ? <div className={styles.actions}>
      <button type="button" disabled={busy}
        onClick={() => void run(() => browserPushController().completeActivation())}>
        Concluir ativação
      </button>
    </div> : null}
    {(hasDevice || state.optedIn) && supported === true ? <div className={styles.actions}>
      <button type="button" className={styles.secondary} disabled={busy}
        onClick={() => void run(() => browserPushController().revoke(), true)}>
        Desativar neste aparelho
      </button>
    </div> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
  </section>;
}
