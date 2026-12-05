"use client";

import { useActionState, useEffect, useEffectEvent, useRef, useState } from "react";
import type { MosaicDraftChange, MosaicOnboardingStatus, MosaicSetupCode } from "@/src/lib/vip-mosaic-onboarding-contract";
import { OnboardingSteps } from "@/src/components/onboarding-steps";
import { MosaicFrameEditor } from "./mosaic-frame-editor";
import { MosaicCameraNames, setupImageUrl } from "./mosaic-setup-images";
import styles from "./mosaic-onboarding.module.css";

const statusUrl = "/api/vip/mosaic/onboarding";
const previewRequestInterval = 120_000;
const requestImage = (installation: string) => fetch(`/api/vip/mosaic/setup?installation=${installation}`, {
  method: "POST", signal: AbortSignal.timeout(6_000),
});
const steps = [
  { key: "install", label: "Instalar" }, { key: "connect", label: "Conectar" }, { key: "select", label: "Selecionar" },
  { key: "identify", label: "Identificar" }, { key: "review", label: "Conferir" },
];

export function MosaicOnboarding({ organization, initial, issueCodeAction }: {
  organization: string;
  initial: MosaicOnboardingStatus | null;
  issueCodeAction(previous: MosaicSetupCode): Promise<MosaicSetupCode>;
}) {
  const [state, setState] = useState(initial);
  const [code, issue, issuing] = useActionState(issueCodeAction, null);
  const [copied, setCopied] = useState("");
  const [working, setWorking] = useState(false);
  const [editing, setEditing] = useState<"selection" | "names" | null>(null);
  const [connection, setConnection] = useState<"ok" | "retrying" | "denied">("ok");
  const [error, setError] = useState("");
  const [failedPreview, setFailedPreview] = useState<string | null>(null);
  const lastAutomaticRequest = useRef<{ installation: string; retryAfter: number } | null>(null);
  const epoch = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const buttonsDisabled = working || connection !== "ok";
  const draft = state?.draft;
  const installation = state?.installation;
  const hasCameras = !!state?.cameras.length;
  const image = installation && state.previewId ? setupImageUrl(installation, state.previewId) : null;
  const synchronized = state?.synchronization;
  const mapCurrent = synchronized?.revision === draft?.revision ? synchronized : null;
  const sameImage = image && draft?.imageId === state?.previewId ? image : null;
  const online = connection === "ok" && !!state?.connected;
  const live = online && state?.capture === "available";
  const captureIssue = state?.operation?.captureIssue;
  const captureHelp = !online ? "Aguardando o aplicativo se conectar novamente. O pareamento já está salvo."
    : captureIssue === "window_minimized" ? "Restaure a janela das câmeras. Ela pode ficar atrás de outros aplicativos."
    : captureIssue === "session_locked" ? "Desbloqueie o Windows e autorize novamente a janela das câmeras."
    : captureIssue === "capture_frame_gap" ? "A captura está interrompida. Estamos aguardando uma imagem atual da janela autorizada."
    : "Abra a janela das câmeras e confira se ela continua autorizada no aplicativo.";
  const validCode = !installation && code?.code && code.expiresAt && Date.parse(code.expiresAt) > Date.now() ? code.code : "";
  const step = editing === "selection" ? 2 : editing === "names" && draft ? 3 :
    hasCameras || draft?.stage === "review" ? 4 : draft ? 3 : state?.imageReceived ? 2 :
    installation || state?.codeRequested || validCode ? 1 : 0;

  const load = useEffectEvent(async (signal: AbortSignal) => {
    const observed = epoch.current;
    try {
      const response = await fetch(statusUrl, { cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]) });
      if (observed !== epoch.current || signal.aborted) return;
      if (response.status === 403 || response.status === 404) {
        setState(null);
        setEditing(null);
        setConnection("denied");
        return;
      }
      if (!response.ok) throw new Error("unavailable");
      const current = await response.json() as MosaicOnboardingStatus;
      if (observed !== epoch.current || signal.aborted) return;
      setState(current);
      setConnection("ok");
    } catch {
      if (observed === epoch.current && !signal.aborted) setConnection("retrying");
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    async function poll() {
      await load(controller.signal);
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 2_000);
    }
    void poll();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, []);

  useEffect(() => {
    if (!installation || !state?.imageReceived || !live || !state.previewAllowed || state.requestPending ||
        working || step > 2 || (image && image !== failedPreview) || document.visibilityState !== "visible") return;
    const now = Date.now();
    const last = lastAutomaticRequest.current;
    if (last?.installation === installation && now < last.retryAfter) return;
    lastAutomaticRequest.current = { installation, retryAfter: now + previewRequestInterval };
    // The status poll observes the server's request and the new image ID.
    void requestImage(installation).catch(() => undefined);
  }, [state, installation, live, working, step, image, failedPreview]);

  const previousStep = useRef(step);
  useEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    window.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, [step]);

  async function save(change: MosaicDraftChange) {
    setWorking(true);
    setError("");
    epoch.current++;
    try {
      const response = await fetch(statusUrl, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(change), signal: AbortSignal.timeout(7_000) });
      if (!response.ok) {
        setError(response.status === 409 ? "A configuração foi atualizada. Confira a imagem e tente novamente."
          : response.status === 400 ? "Confira os quadros selecionados e os nomes informados."
          : "Não foi possível salvar agora. Confira a conexão e tente novamente.");
        return;
      }
      const saved = await response.json() as MosaicOnboardingStatus;
      epoch.current++;
      setState(saved);
      setEditing(null);
    } catch {
      setError("Não foi possível confirmar o salvamento. A página verificará a configuração ao reconectar.");
    } finally { setWorking(false); }
  }

  async function refreshImage() {
    if (!installation) return;
    setWorking(true);
    setError("");
    try {
      const response = await requestImage(installation);
      if (!response.ok) {
        setError(response.status === 429 ? "Aguarde alguns segundos antes de pedir outra imagem."
          : "Não foi possível solicitar uma imagem. Confira se o aplicativo está conectado.");
        return;
      }
      epoch.current++;
      setState((previous) => previous && { ...previous, requestPending: true });
    } catch { setError("Não foi possível solicitar uma imagem. Tente novamente quando a conexão voltar."); }
    finally { setWorking(false); }
  }

  const operation = state?.operation;
  const monitoringLabel = !online ? "Aplicativo desconectado" : !live && operation?.requested ? "Imagem das câmeras indisponível"
    : state?.monitoring ? operation && operation.healthyCameras < operation.totalCameras
      ? "Monitoramento parcialmente disponível" : "Monitoramento ativo"
    : operation?.requested ? operation.recovering ? "Recuperando monitoramento"
      : operation.authorized ? "Ativação solicitada · aguardando confirmação" : "Autorização indisponível"
    : "Aguardando autorização";
  const dateLabel = (date: string | null | undefined) => date ? new Date(date).toLocaleString("pt-BR") : "Aguardando";
  const title = ["Instale a MonitorIA VIP Mosaico",
    !installation ? "Conecte o aplicativo" : online ? "Aguardando imagem das câmeras" : "Aguardando conexão do aplicativo",
    "Escolha as câmeras que deseja acompanhar", "Dê um nome às câmeras", "Confira suas câmeras"][step];

  return <main className={styles.page}>
    <header className={styles.header}>
      <div className={styles.brand}><img src="/vip-favicon.svg" alt="" width={30} height={30} />
        <span>Monitor<em>IA</em> <small>VIP</small></span></div>
      <div className={styles.account}><span>{organization}</span>
        <form action="/auth/signout" method="post"><button type="submit">Sair</button></form></div>
    </header>
    <OnboardingSteps steps={steps} current={step} className={styles.progress} label="Progresso da configuração do Mosaico" />

    <section className={styles.surface} data-wide={step === 2 || step === 3}>
      {connection === "denied" ? <>
        <h1>O acesso à configuração está indisponível</h1>
        <p>Verifique se você está na conta e na organização corretas.</p>
        <a className={styles.primary} href="/vip/onboarding">Voltar ao painel VIP</a>
      </> : <>
        {!state ? <><h1>Preparando sua configuração</h1>
          <p className={styles.waiting} role="status">{connection === "retrying" ? "Reconectando à MonitorIA…" : "Verificando a instalação…"}</p></> : <>
          <h1 ref={heading} tabIndex={-1}>{title}</h1>
          {connection === "retrying" && <p className={styles.notice} role="status">A conexão com o painel caiu. A configuração salva será mantida.</p>}
          {error && <p className={styles.notice} role="alert">{error}</p>}

          {step === 0 && <>
            <p>Use o instalador Windows que você recebeu da MonitorIA.</p>
            <div className={styles.setupFile}><strong>MonitorIA VIP Mosaico</strong><small>Instalador para Windows · acesso restrito</small></div>
            <form action={issue}><button className={styles.primary} disabled={issuing || buttonsDisabled} type="submit">
              {issuing ? "Preparando código…" : "Já instalei o aplicativo"}</button></form>
            {code?.message && !validCode && <p role="status">{code.message}</p>}
          </>}

          {step === 1 && (!installation ? <>
            <p>Abra a MonitorIA VIP Mosaico no Windows, selecione a janela das câmeras e cole o código abaixo.</p>
            {validCode ? <>
              <div className={styles.code}><code>{validCode}</code>
                <button className={styles.primary} type="button" onClick={async () => {
                  try { await navigator.clipboard.writeText(validCode); setCopied(validCode); }
                  catch { setError("Selecione e copie o código exibido."); }
                }}>{copied === validCode ? "Copiado" : "Copiar código"}</button>
              </div>
              <p className={styles.waiting} role="status">Aguardando conexão do aplicativo</p>
              <p>O código vale até 15 minutos. A página avança assim que o aplicativo se conectar.</p>
            </> : <form action={issue}><button className={styles.primary} disabled={issuing || buttonsDisabled} type="submit">
              {issuing ? "Gerando código…" : "Gerar código de pareamento"}</button></form>}
            {code?.message && !validCode && <p role="status">{code.message}</p>}
          </> : <>
            {online ? <p className={styles.connected}>Aplicativo conectado</p> : <p className={styles.waiting} role="status">Aguardando o computador voltar a se conectar</p>}
            <p>{live ? "A página avança assim que receber a imagem." : captureHelp}</p>
            {online && live && state.previewAllowed && <button className={styles.primary} type="button"
              onClick={() => void refreshImage()} disabled={buttonsDisabled || state.requestPending}>
              {state.requestPending ? "Aguardando nova imagem…" : "Solicitar imagem"}</button>}
          </>)}

          {step === 2 && <>
            <p>Clique em um quadro para ajustar. Para criar um quadro, arraste sobre uma área livre da imagem.</p>
            {!live && image && <p className={styles.notice} role="status">A última imagem continua aqui. Confira se a janela das câmeras está aberta e autorizada para continuar.</p>}
            {(!image || image === failedPreview) && <p className={styles.notice} role="status">
              {live ? "Aguardando uma imagem atual das câmeras." : captureHelp}
            </p>}
            <MosaicFrameEditor image={image ?? ""} limit={state.cameraLimit}
              draft={draft ?? null} disabled={buttonsDisabled || !live || state.requestPending}
              onImageAvailability={(src, available) => setFailedPreview((current) => available ? (current === src ? null : current) : src)}
              needsOriginReview={synchronized?.previewNeedsConfirmation} onSave={(tiles, confirmedSource) => void save({
                action: "selection", previousRevision: draft?.revision ?? null, imageId: state.previewId!, tiles, ...(confirmedSource ? { confirmedSource: true } : {}),
              })} />
            {online && live && state.previewAllowed && <button type="button" className={styles.secondary} onClick={() => void refreshImage()}
              disabled={buttonsDisabled || state.requestPending}>{state.requestPending ? "Aguardando nova imagem…" : "Atualizar imagem"}</button>}
            {draft && editing && <button type="button" className={styles.secondary} onClick={() => setEditing(null)}>Voltar à configuração salva</button>}
          </>}

          {step === 3 && draft && <>
            <p>Use nomes fáceis de reconhecer no painel, como Entrada ou Caixa 1.</p>
            <MosaicCameraNames key={draft.revision} draft={draft} image={sameImage} disabled={buttonsDisabled}
              onSave={(tiles) => void save({ action: "names", previousRevision: draft.revision, tiles })} />
            <button className={styles.secondary} type="button" disabled={buttonsDisabled} onClick={() => setEditing("selection")}>Rever quadros</button>
          </>}

          {step === 4 && <>
            <p>{hasCameras ? "Estas são as câmeras vinculadas à sua instalação." : "Esta seleção está salva no painel."}</p>
            <ul className={styles.cameraSummary}>{(hasCameras ? state.cameras : draft?.tiles ?? []).map((tile) =>
              <li key={tile.id}>{tile.name}</li>)}</ul>
            <dl className={styles.checklist}>
              <div><dt>Aplicativo</dt><dd data-ok={online}>{online ? "Conectado" : "Aguardando conexão"}</dd></div>
              <div><dt>Imagem das câmeras</dt><dd data-ok={live}>{live ? "Disponível" : "Aguardando imagem"}</dd></div>
              <div><dt>Configuração</dt><dd data-ok={state.mapApplied || mapCurrent?.state === "applied" && live}>{state.mapApplied || mapCurrent?.state === "applied" && live ? "Aplicada no aplicativo" :
                mapCurrent?.state === "applied" ? "Aplicada, aguardando imagem" :
                mapCurrent?.state === "pending" ? "Enviada, aguardando o aplicativo" :
                mapCurrent?.state === "rejected" || mapCurrent?.state === "source_changed" ? "Requer conferência da imagem" :
                hasCameras ? "Aguardando confirmação do aplicativo" : "Salva, aguardando aplicação"}</dd></div>
              <div><dt>Monitoramento</dt><dd data-ok={online && state.monitoring}>{operation ? monitoringLabel : online && state.monitoring ? "Ativo" :
                online && state.operationalAllowed ? "Autorizado, aguardando o aplicativo" : "Aguardando autorização"}</dd></div>
            </dl>
            {mapCurrent?.state === "source_changed" && <p role="status">A imagem das câmeras mudou. Abra os quadros salvos e confira a nova imagem para enviar a configuração.</p>}
            {mapCurrent?.state === "rejected" && <p role="status">Confira os quadros com uma nova imagem. Se já havia uma configuração válida, ela continua disponível.</p>}
            {operation?.requested && !live && online && <p role="status">{
              operation.captureIssue === "window_minimized" ? "Restaure a janela das câmeras. Ela pode ficar atrás de outros aplicativos."
                : operation.captureIssue === "session_locked" ? "Desbloqueie o Windows e autorize novamente a janela das câmeras."
                : operation.captureIssue === "geometry_changed" ? "Confira se a janela das câmeras voltou ao tamanho usado na configuração."
                : "Abra novamente a janela das câmeras e confira se ela continua autorizada."
            }</p>}
            {operation?.issue === "reference_missing" && <p role="status">Confira a imagem atual e confirme os quadros salvos para recuperar o monitoramento.</p>}
            {operation?.healthState === "healthy" && operation.healthChangedAt &&
              <p role="status">Monitoramento confirmado em {dateLabel(operation.healthChangedAt)}.</p>}
            {!!operation?.pending && <p role="status">Envio de acontecimentos pendente. A MonitorIA tentará novamente.</p>}
            {operation && <details>
              <summary>Últimas confirmações</summary>
              <dl><div><dt>Comunicação</dt><dd>{dateLabel(operation.lastContact)}</dd></div>
                <div><dt>Imagem válida</dt><dd>{dateLabel(operation.lastImage)}</dd></div>
                <div><dt>Monitoramento</dt><dd>{dateLabel(operation.lastConfirmation)}</dd></div></dl>
            </details>}
            {hasCameras && draft && !operation?.requested && !mapCurrent &&
              <p>Confira se os quadros salvos ainda correspondem às mesmas câmeras antes de enviar a configuração.</p>}
            {draft && <>
              {!mapCurrent && <button className={styles.primary} type="button" disabled={buttonsDisabled || !live}
                onClick={() => void save({ action: "publish", previousRevision: draft.revision })}>Enviar configuração ao aplicativo</button>}
              {mapCurrent?.state === "applied" && operation?.authorized && !operation.requested &&
                <button type="button" className={styles.primary} disabled={buttonsDisabled || !live}
                  onClick={() => void save({ action: "activate", previousRevision: draft.revision })}>Ativar monitoramento</button>}
              <div className={styles.editorTools}>
                <button className={styles.secondary} type="button" disabled={buttonsDisabled}
                  onClick={() => setEditing("selection")}>Editar quadros</button>
                <button className={styles.secondary} type="button" disabled={buttonsDisabled}
                  onClick={() => setEditing("names")}>Editar nomes</button>
              </div>
            </>}
          </>}
        </>}
      </>}
    </section>
  </main>;
}
