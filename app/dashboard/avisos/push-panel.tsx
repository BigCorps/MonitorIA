"use client";

import { useEffect, useState } from "react";
import { browserPushController, pushSupported, readPushContext } from "@/src/avisos/push-browser";
import type { PushContext, PushState } from "@/src/avisos/push-types";
import styles from "./avisos.module.css";

const phaseLabels: Record<PushState["phase"], string> = {
  revalidation_pending: "Consentimento anterior · aguardando revalidação",
  idle: "Ainda não preparado", preparing: "Preparando navegador…",
  permission_required: "Aguardando sua permissão", confirmation_required: "Aguardando confirmação da assinatura",
  verified: "Assinatura verificada neste navegador", revoked: "Desativado localmente · revogação definitiva não confirmada",
  unavailable: "Configuração não concluída",
};
export function AvisosPushPanel() {
  const [config, setConfig] = useState<PushContext | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [state, setState] = useState<PushState>({ phase: "idle", permission: "default", optedIn: false, subscriptionId: null, identityConfirmed: false });
  useEffect(() => {
    let mounted = true;
    const controller = browserPushController();
    setSupported(pushSupported());
    setState(controller.snapshot);
    const unsubscribe = controller.subscribe(() => { if (mounted) setState(controller.snapshot); });
    void readPushContext().then(value => { if (mounted) setConfig(value); })
      .catch(error => { if (mounted) setError(error?.code === "active_organization_required"
        ? "Há mais de uma organização na sua conta. O Push aguarda um contexto de organização explícito e validado; nenhuma inscrição será preparada."
        : "Não foi possível conferir a configuração agora. Atualize a página para tentar novamente."); });
    return () => { mounted = false; unsubscribe(); };
  }, []);
  const run = async (operation: () => Promise<void>, revocation = false) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await operation(); if (revocation) setConsent(false); }
    catch (error) {
      if (error instanceof Error && error.message === "push_coordination_unavailable") {
        setError("Este navegador não oferece a coordenação segura entre abas necessária para preparar o Push. Use um navegador atualizado.");
        return;
      }
      if (error instanceof Error && ["push_reload_required", "push_context_replaced", "push_sdk_timeout"].includes(error.message)) {
        setError("Este contexto precisa ser revalidado. Recarregue a página; a inscrição de outra aba não será cancelada automaticamente.");
        return;
      }
      setError(revocation
        ? "Não foi possível confirmar todo o cancelamento. Bloqueie as notificações nas permissões do navegador e tente novamente."
        : "A configuração não foi concluída. Confira a permissão do navegador e tente novamente. Nenhum envio foi ativado.");
    } finally { setBusy(false); }
  };
  const available = config?.registrationEnabled === true && supported === true;
  return <div className={styles.root}>
    <div className={styles.notice} role="status">
      <strong>Preparação · envios desativados</strong>
      <p>Esta primeira fase configura o Push. Nenhum aviso está sendo enviado e nenhum crédito será utilizado.</p>
    </div>
    <div className={styles.grid}>
      <section className={styles.card} aria-labelledby="push-title">
        <span className={styles.eyebrow}>NESTE NAVEGADOR</span>
        <h2 id="push-title">Push gratuito</h2>
        <p>Você escolhe quando permitir e pode cancelar a qualquer momento. A permissão vale separadamente no site Standard e no VIP.</p>
        <div className={styles.status} aria-live="polite">{phaseLabels[state.phase]}</div>
        {config?.status === "origin_unavailable" ? <p>O Push só pode ser configurado nos domínios oficiais Standard e VIP. A prévia não cria assinaturas reais.</p> : null}
        {config?.status === "configuration_pending" ? <p>A preparação depende da configuração segura do serviço. Você não precisa permitir notificações agora.</p> : null}
        {supported === false ? <p>Este navegador não oferece os recursos necessários. No iPhone ou iPad, abra o MonitorIA pela tela inicial após adicioná-lo a ela.</p> : null}
        <dl className={styles.checks}>
          <div><dt>Permissão do navegador</dt><dd>{{ default: "Ainda não solicitada", granted: "Permitida pelo navegador", denied: "Bloqueada pelo navegador", unsupported: "Não disponível neste navegador" }[state.permission]}</dd></div>
          <div><dt>Assinatura OneSignal</dt><dd>{state.identityConfirmed && state.optedIn ? "Confirmada" : state.optedIn ? "Reportada pelo SDK · aguardando revalidação" : "Não confirmada"}</dd></div>
          <div><dt>Vínculo com sua conta</dt><dd>{state.identityConfirmed ? "Conferido nesta sessão" : "Não confirmado"}</dd></div>
          <div><dt>Envio de avisos</dt><dd>Desativado</dd></div>
        </dl>
        {state.subscriptionId ? <details><summary>Identificador desta assinatura</summary><code className={styles.identifier}>{state.subscriptionId}</code></details> : null}
        <label className={styles.consent}>
          <input type="checkbox" checked={consent} disabled={!available || busy} onChange={event => setConsent(event.target.checked)} />
          <span>Concordo em preparar o Push neste navegador e compartilhar com o provedor somente os identificadores necessários. Isso não ativa envios.</span>
        </label>
        <div className={styles.actions}>
          <button type="button" disabled={!available || !consent || busy} onClick={() => void run(() => browserPushController().prepare(consent))}>Concordar e preparar</button>
          <button type="button" disabled={!available || busy || (state.phase !== "permission_required" || state.permission === "denied" || state.permission === "unsupported")} onClick={() => void run(() => browserPushController().requestPermission())}>Permitir neste navegador</button>
          <button type="button" disabled={!available || busy || !["confirmation_required", "revalidation_pending"].includes(state.phase)} onClick={() => void run(() => browserPushController().sessionKey ? browserPushController().confirm() : browserPushController().restore(config!))}>Revalidar assinatura</button>
          <button type="button" className={styles.secondary} disabled={busy || supported !== true} onClick={() => void run(() => browserPushController().revoke(), true)}>Desativar neste navegador</button>
        </div>
        <p className={styles.hint}>Se você bloqueou a permissão, libere-a nas configurações do navegador. Desativar aqui não altera a permissão do sistema. A limpeza local não comprova revogação definitiva no backend nem apaga dados já mantidos pelo provedor.</p>
      </section>
      <section className={styles.card} aria-labelledby="channels-title">
        <span className={styles.eyebrow}>PRÓXIMAS FASES</span>
        <h2 id="channels-title">Um canal por aviso</h2>
        <p>Os canais pagos dependerão de créditos disponíveis e confirmação prévia. Não há contratação ou consumo nesta tela.</p>
        <fieldset className={styles.channels} disabled>
          <legend>Canais planejados · seleção ainda indisponível</legend>
          <label><input type="radio" name="future-aviso-channel" defaultChecked /> Push gratuito</label>
          <label><input type="radio" name="future-aviso-channel" /> SMS · com créditos</label>
          <label><input type="radio" name="future-aviso-channel" /> WhatsApp · com créditos</label>
        </fieldset>
        <div className={styles.empty}>
          <strong>Histórico de avisos ainda indisponível</strong>
          <p>A fila de avisos será preparada em uma próxima fase. Não há envios simulados nesta área.</p>
        </div>
        <p className={styles.hint}>As futuras evidências exigirão login e autorização da sua organização. Imagens e vídeos não serão publicados em links abertos.</p>
      </section>
    </div>
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
  </div>;
}
