"use client";

import { useEffect, useState } from "react";
import { browserPushController, pushSupported, readPushContext, rememberedPushConsent, PUSH_CONTEXT_EVENT } from "@/src/avisos/push-browser";
import { PushClientError, type PushContext, type PushState } from "@/src/avisos/push-types";
import styles from "./avisos.module.css";

/** Only customer-facing choices belong here. Device/provider diagnostics stay server-side. */
export function AvisosPushPanel({pilotReady=false,protect=false}:{pilotReady?:boolean;protect?:boolean}) {
  const [config, setConfig] = useState<PushContext | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [consent, setConsent] = useState(false);
  const [hasConsent, setHasConsent] = useState(false);
  // Never flash "pending" while restoring an already-enabled device.
  const [initialRestorePending, setInitialRestorePending] = useState(true);
  const [busy, setBusy] = useState(false);
  const [testAvailable, setTestAvailable] = useState(false);
  const [testBusy, setTestBusy] = useState(false);
  const [testMessage, setTestMessage] = useState("");
  const [error, setError] = useState("");
  const [state, setState] = useState<PushState>({
    phase: "idle", permission: "default", optedIn: false, subscriptionId: null, identityConfirmed: false,
  });
  useEffect(() => {
    let mounted = true;
    const controller = browserPushController();
    setSupported(pushSupported());
    setState(controller.snapshot);
    const initialConsent = rememberedPushConsent() !== null;
    if (!initialConsent || controller.snapshot.phase === "verified") setInitialRestorePending(false);
    const refreshConsent = () => { if (mounted) setHasConsent(rememberedPushConsent() !== null); };
    refreshConsent();
    window.addEventListener(PUSH_CONTEXT_EVENT, refreshConsent);
    window.addEventListener("storage", refreshConsent);
    window.addEventListener("pageshow", refreshConsent);
    const unsubscribe = controller.subscribe(() => {
      if (!mounted) return;
      setState(controller.snapshot);
      if (controller.snapshot.phase === "verified" || controller.snapshot.phase === "unavailable" ||
          rememberedPushConsent() === null) setInitialRestorePending(false);
    });
    // If the service is temporarily unavailable, stop the spinner without
    // falsely labelling a previously active device as a pending activation.
    const restoreDeadline = window.setTimeout(() => {
      if (mounted) setInitialRestorePending(false);
    }, 10000);
    void readPushContext().then(value => { if (mounted) setConfig(value); })
      .catch(() => { if (mounted) setConfig(null); });
    return () => {
      mounted = false; window.clearTimeout(restoreDeadline); unsubscribe();
      window.removeEventListener(PUSH_CONTEXT_EVENT, refreshConsent);
      window.removeEventListener("storage", refreshConsent);
      window.removeEventListener("pageshow", refreshConsent);
    };
  }, []);

  const run = async (operation: () => Promise<void>, revocation = false) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await operation(); if (revocation) setConsent(false); }
    catch (reason) {
      if (reason instanceof Error && reason.message === "push_recovery_rate_limited") {
        setError("Foram feitas várias tentativas de ativação. Aguarde cinco minutos antes de tentar novamente.");
      } else if (reason instanceof Error && reason.message === "push_coordination_unavailable") {
        setError("Para ativar as notificações, use um navegador atualizado.");
      } else if (reason instanceof Error && reason.message === "push_subscription_pending") {
        setError("As notificações estão permitidas no navegador, mas a assinatura deste aparelho ainda não foi concluída. Não é necessário limpar os dados do site.");
      } else if (reason instanceof Error && reason.message === "push_consent_not_saved") {
        setError("Não foi possível salvar sua autorização neste navegador. Permita que o site armazene dados e tente novamente.");
      } else if (reason instanceof Error && reason.message === "push_consent_missing") {
        setHasConsent(false);
        setError("Confirme novamente sua autorização abaixo para concluir a ativação.");
      } else if (reason instanceof Error && ["push_reload_required","push_context_replaced","push_sdk_timeout"].includes(reason.message)) {
        setError("Não foi possível concluir. Atualize a página e tente novamente.");
      } else if (reason instanceof PushClientError && reason.code === "push_native_subscription_pending") {
        setError("O navegador permitiu notificações, mas ainda não criou uma assinatura Push válida neste aparelho. A ativação permanece pendente; não é necessário apagar cookies ou alterar permissões.");
      } else if (reason instanceof PushClientError && ["push_confirmation_pending","push_confirmation_unavailable","push_not_confirmed"].includes(reason.code)) {
        setError("A permissão foi concedida, mas a assinatura Push deste aparelho ainda não foi confirmada. Os avisos automáticos continuam desativados.");
      } else if ((reason instanceof PushClientError && reason.code === "push_provider_configuration_unavailable") || (reason instanceof Error && reason.message === "push_provider_configuration_unavailable")) {
        setError("A autorização foi aceita, mas a conexão para concluir a ativação está temporariamente indisponível. Tente novamente mais tarde.");
      } else if (reason instanceof PushClientError && ["push_identity_mismatch","push_context_changed","push_context_missing"].includes(reason.code)) {
        setError("Sua sessão mudou. Atualize a página e tente concluir a ativação novamente.");
      } else {
        setError(revocation
          ? "Não foi possível concluir o cancelamento. Bloqueie também as notificações nas configurações do aparelho."
          : "Não foi possível concluir a ativação agora. Aguarde alguns segundos e tente novamente.");
      }
    } finally { setBusy(false); setHasConsent(rememberedPushConsent() !== null); }
  };

  const available = config?.registrationEnabled === true;
  const verified = state.phase === "verified" && state.optedIn && state.identityConfirmed;
  const hasDevice = verified || state.phase === "revoked" || state.phase === "revalidation_pending";
  // A first confirm can fail while OneSignal still marks the new subscription
  // disabled; the subscription listener confirms seconds later. Drop the stale error.
  useEffect(() => { if (verified) setError(""); }, [verified]);
  useEffect(() => {
    if(protect || !verified) { setTestAvailable(false); return; }
    let live=true;
    void fetch("/api/avisos/push-test", { cache:"no-store",credentials:"same-origin" })
      .then(async response => response.ok ? response.json() as Promise<{available?:boolean}> : {available:false})
      .then(data => { if(live) setTestAvailable(data.available===true); })
      .catch(() => { if(live) setTestAvailable(false); });
    return () => { live=false; };
  }, [verified, protect]);
  async function sendSingleTest() {
    if(testBusy || !testAvailable || !verified) return;
    setTestBusy(true);setTestMessage("");
    // OneSignal may deliver even when its acknowledgement is lost. Do not offer a second click.
    setTestAvailable(false);
    try {
      const response=await fetch("/api/avisos/push-test",{
        method:"POST",credentials:"same-origin",cache:"no-store",
        headers:{"Content-Type":"application/json"},body:"{}",
      });
      const result=await response.json() as {ok?:boolean;accepted?:boolean;error?:string};
      if(response.ok && result.accepted===true) {
        setTestAvailable(false);
        setTestMessage("Teste enviado para este aparelho. Confira as notificações; o recebimento pode levar alguns segundos.");
      } else if(response.status===429) {
        setTestAvailable(false);
        setTestMessage("O teste deste aparelho já foi solicitado hoje.");
      } else {
        setTestMessage("Não foi possível confirmar o resultado. Se você recebeu a notificação, o teste funcionou. Evite solicitar outro hoje.");
      }
    } catch {
      setTestMessage("Não foi possível confirmar o resultado. Se você recebeu a notificação, o teste funcionou. Evite solicitar outro hoje.");
    } finally {setTestBusy(false);}
  }

  // When the feature is not available, hide its entire setup panel rather than
  // showing consumers disabled checklists, service names or technical diagnostics.
  if (!available && !hasDevice && !protect) return null;

  const blocked = state.permission === "denied" || state.permission === "unsupported";
  // Never offer an impossible "complete" action after consent disappears.
  // Explicit opt-in is required before creating a fresh, user-scoped lease.
  const preparing = ["idle","revoked"].includes(state.phase) || (!hasConsent && state.phase !== "unavailable");
  const needsPermission = hasConsent && state.phase === "permission_required";
  const needsConfirmation = !verified && !busy && !state.failureCode && hasConsent && ["confirmation_required","revalidation_pending"].includes(state.phase);
  return <section className={styles.card} aria-labelledby="avisos-device-title">
    <span className={styles.eyebrow}>{protect ? "EM TODOS OS SEUS DISPOSITIVOS" : "NO SEU APARELHO"}</span>
    <h2 id="avisos-device-title">{protect ? "Notificações Push ilimitadas" : "Notificações neste aparelho"}</h2>
    {protect ? <>
      <p>Receba avisos no celular, tablet ou computador, sem consumir seus créditos. Instale o aplicativo da MonitorIA ou acesse o site em um dispositivo compatível, entre na mesma conta e autorize as notificações.</p>
      <div className={styles.pushDevices} aria-label="Dispositivos compatíveis">
        <span><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 19h2"/></svg>Celular</span>
        <span><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="4" y="2" width="16" height="20" rx="2"/><path d="M11 19h2"/></svg>Tablet</span>
        <span><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M12 17v4M8 21h8"/></svg>Computador</span>
      </div>
      <p className={styles.hint}>Repita a ativação em cada dispositivo em que deseja receber avisos. No iPhone ou iPad, adicione o site à tela inicial e abra por lá.</p>
    </> : <p>Escolha se deseja receber avisos aqui. Você pode mudar essa preferência a qualquer momento.</p>}
    {protect && supported !== null && !available && !hasDevice ? <p role="status">Não foi possível preparar as notificações. Use uma janela normal do navegador e confirme se o site pode armazenar dados e solicitar permissões.</p> : null}
    {pilotReady && !protect ? <p>A confirmação deste aparelho também solicita uma mensagem de boas-vindas. As notificações neste aparelho são gratuitas e não têm cota diária.</p> : null}
    {verified ? <p className={styles.status} role="status">Notificações ativas neste aparelho</p> : null}
    {!verified && initialRestorePending && hasConsent ? <p className={styles.status} role="status" aria-busy="true">
      <span className={styles.statusSpinner} aria-hidden="true"/> Verificando notificações deste aparelho…
    </p> : null}
    {!verified && !initialRestorePending && !state.failureCode && hasConsent &&
      ["confirmation_required","revalidation_pending"].includes(state.phase)
      ? <p className={styles.hint} role="status">Não foi possível confirmar as notificações deste aparelho. Se necessário, use a opção de recuperar a ativação.</p> : null}
    {state.phase === "unavailable" ? <p className={styles.hint} role="status">{state.failureCode === "push_native_service_unavailable" && state.permission === "granted"
      ? "A permissão está concedida, mas o serviço de notificações do navegador não conseguiu cadastrar este aparelho. A mensagem de boas-vindas ainda não foi solicitada."
      : "O serviço de notificações deste navegador está indisponível. A inscrição não foi concluída. Suas outras preferências foram preservadas."}</p> : null}
    {!pilotReady && !protect
      ? <p className={styles.hint}>O recebimento automático ainda não está disponível. Suas preferências ficam salvas para quando o serviço for liberado.</p>
      : null}
    {available && supported === false
      ? <p>Este navegador não permite notificações. No iPhone ou iPad, adicione a MonitorIA à tela inicial e abra por lá.</p>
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
          onClick={() => void run(async () => {
            await browserPushController().prepare(consent);
            if (!rememberedPushConsent()) throw Error("push_consent_not_saved");
          })}>
          {protect ? "Ativar neste dispositivo" : "Ativar neste aparelho"}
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
        onClick={() => {
          if (!rememberedPushConsent()) { setHasConsent(false); return; }
          void run(() => browserPushController().completeActivation());
        }}>
        Recuperar ativação
      </button>
    </div> : null}
    {verified && testAvailable ? <div className={styles.actions}>
      <button type="button" disabled={busy || testBusy} onClick={() => void sendSingleTest()}>
        {testBusy ? "Enviando teste…" : "Enviar notificação de teste"}
      </button>
    </div> : null}
    {testMessage ? <p className={styles.status} role="status">{testMessage}</p> : null}
    {!protect && (hasDevice || state.optedIn) && supported === true ? <div className={styles.actions}>
      <button type="button" className={styles.secondary} disabled={busy}
        onClick={() => void run(() => browserPushController().revoke(), true)}>
        Desativar neste aparelho
      </button>
    </div> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
  </section>;
}

