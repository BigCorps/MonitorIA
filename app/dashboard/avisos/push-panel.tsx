"use client";

import { useEffect, useState } from "react";
import { browserPushController, pushSupported, readPushContext } from "@/src/avisos/push-browser";
import type { PushContext, PushState } from "@/src/avisos/push-types";
import styles from "./avisos.module.css";

const phaseLabels: Record<PushState["phase"], string> = {
  idle: "Ainda não preparado", preparing: "Preparando navegador…",
  permission_required: "Aguardando sua permissão", confirmation_required: "Aguardando confirmação da assinatura",
  verified: "Assinatura verificada neste navegador", revoked: "Consentimento revogado neste navegador",
  unavailable: "Configuração não concluída",
};
export function AvisosPushPanel() {
  const [config, setConfig] = useState<PushContext | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [state, setState] = useState<PushState>({ phase: "idle", permission: false, optedIn: false, subscriptionId: null, identityConfirmed: false });
  useEffect(() => {
    let mounted = true;
    const controller = browserPushController();
    setSupported(pushSupported());
    setState(controller.snapshot);
    const unsubscribe = controller.subscribe(() => { if (mounted) setState(controller.snapshot); });
    void readPushContext().then(value => { if (mounted) setConfig(value); })
      .catch(() => { if (mounted) setError("Não foi possível conferir a configuração agora. Atualize a página para tentar novamente."); });
    return () => { mounted = false; unsubscribe(); };
  }, []);
  const run = async (operation: () => Promise<void>, revocation = false) => {
    if (busy) return;
    setBusy(true); setError("");
    try { await operation(); if (revocation) setConsent(false); }
    catch {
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
          <div><dt>Permissão do navegador</dt><dd>{state.permission ? "Confirmada" : "Não confirmada"}</dd></div>
          <div><dt>Assinatura ativa</dt><dd>{state.optedIn ? "Sim" : "Não confirmada"}</dd></div>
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
          <button type="button" disabled={!available || busy || state.phase !== "permission_required"} onClick={() => void run(() => browserPushController().requestPermission())}>Permitir neste navegador</button>
          <button type="button" disabled={!available || busy || state.phase !== "confirmation_required"} onClick={() => void run(() => browserPushController().confirm())}>Confirmar assinatura</button>
          <button type="button" className={styles.secondary} disabled={busy || supported !== true} onClick={() => void run(() => browserPushController().revoke(), true)}>Revogar consentimento</button>
        </div>
        <p className={styles.hint}>Se você bloqueou a permissão, libere-a nas configurações do navegador. Revogar aqui não altera a permissão do sistema nem apaga dados já mantidos pelo provedor.</p>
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
