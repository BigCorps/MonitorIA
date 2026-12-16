"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { TrialCameraPreview } from "@/app/dashboard/trial/trial-camera-preview";
import { catalogPlanCode, type CandidatePlanFeatures } from "@/src/billing/catalog-v2";
import type { CommercialPlanCode } from "@/src/billing/types";
import { candidateResume, candidateStage, resumableDraft, candidateCommercialChoice, type CandidateDraft } from "@/src/onboarding/candidate/contract";
import type { CameraProductStatus } from "@/src/camera/product-state";
import styles from "./setup-journey.module.css";

const draftKey = "monitoria.setup.candidate.v1";
const login = `/login?next=${encodeURIComponent(candidateResume)}`;
const platformLabels = { windows: "Windows", linux: "Linux", cloud: "Não tenho computador disponível" };
const stageTitles = {
  quantity: "Quantas câmeras você possui?",
  platform: "Qual computador está disponível no estabelecimento?",
  company: "Qual é o nome da empresa?",
  connect: "Conecte suas câmeras",
  cameras: "Confira suas câmeras",
  choose: "Escolha como continuar",
};

export type SetupCamera = {
  id: string; name: string; siteName: string; status: CameraProductStatus; connected: boolean;
  previewId: string | null; capturedAt: string | null;
};

export function SetupJourney({ plans, incomingPlan, incomingQuantity, resume, signedIn, verified, canConfigure, hasSite, cameras,
  cloudAssistant, whatsappUrl }: {
  plans: CandidatePlanFeatures[]; incomingPlan?: CommercialPlanCode; incomingQuantity?: number; resume: boolean;
  signedIn: boolean; verified: boolean; canConfigure: boolean; hasSite: boolean; cameras: SetupCamera[]; cloudAssistant: ReactNode;
  whatsappUrl: string;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<CandidateDraft>({
    version: 1, savedAt: 0, stage: incomingQuantity !== undefined || incomingPlan !== undefined ? "platform" : "quantity",
    quantity: incomingQuantity ?? 1, plan: incomingPlan, company: "", method: "automatic",
  });
  const [loaded, setLoaded] = useState(false);
  const [connectionChoices, setConnectionChoices] = useState<Record<string, CommercialPlanCode | "off">>({});
  const [processing, setProcessing] = useState<Record<string, "local" | "cloud">>({});
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [initialSelection] = useState({ incomingPlan, incomingQuantity, resume });

  useEffect(() => {
    try {
      const raw = localStorage.getItem(draftKey);
      const saved = raw ? resumableDraft(JSON.parse(raw), Date.now()) : null;
      const { incomingPlan, incomingQuantity, resume } = initialSelection;
      if (saved) {
        const changedSelection = (incomingQuantity !== undefined && incomingQuantity !== saved.quantity) ||
          (incomingPlan !== undefined && incomingPlan !== saved.plan);
        setDraft(resume || !changedSelection ? saved : {
          ...saved, stage: "platform", quantity: incomingQuantity ?? saved.quantity, plan: incomingPlan ?? saved.plan,
        });
      }
      if (incomingPlan !== undefined || incomingQuantity !== undefined) {
        // Consume the landing selection once so a reload restores the user's latest choices.
        const url = new URL(window.location.href);
        url.searchParams.delete("plan");
        url.searchParams.delete("quantidade");
        window.history.replaceState(window.history.state, "", url);
      }
    } catch {
      setStorageUnavailable(true);
    } finally {
      setLoaded(true);
    }
  }, [initialSelection]);

  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.setItem(draftKey, JSON.stringify({ ...draft, savedAt: Date.now() }));
    } catch {
      setStorageUnavailable(true);
    }
  }, [draft, loaded]);

  const change = (values: Partial<CandidateDraft>) => setDraft((current) => ({ ...current, ...values }));
  const activeStage = !verified && (draft.stage === "cameras" || draft.stage === "choose") ? "connect" : draft.stage;
  const stepIndex = candidateStage.options.indexOf(activeStage);
  const local = draft.platform !== "cloud";
  const connected = cameras.filter((camera) => camera.connected || camera.status === "monitoring");
  const selected = connected.flatMap((camera) => {
    const plan = candidateCommercialChoice(connectionChoices[camera.id], draft.plan, local);
    return plan !== "off" ? [{ cameraId: camera.id, cameraName: camera.name, planCode: plan }] : [];
  });
  const eligiblePlans = local ? plans : plans.filter((plan) => plan.cloudEvidenceDays !== null);
  const next = (stage: CandidateDraft["stage"]) => change({ stage });

  if (!loaded) return <main className={styles.page}><p role="status">Carregando sua configuração…</p></main>;

  return <main className={styles.page}>
    <header className={styles.header}><Link href="/">MonitorIA</Link>
      <p>{draft.quantity} {draft.quantity === 1 ? "câmera" : "câmeras"}
        {draft.plan ? ` · ${plans.find((plan) => plan.code === draft.plan)?.displayName ?? ""}` : ""}
        {activeStage !== "quantity" && <button type="button" onClick={() => next("quantity")}>Alterar seleção</button>}</p>
    </header>
    <section className={styles.card} aria-labelledby="setup-step">
      <h1 id="setup-step">{stageTitles[activeStage]}</h1>
      {activeStage === "quantity" && <form onSubmit={(event) => { event.preventDefault(); next("platform"); }}>
        <label>Quantidade de câmeras<input aria-label="Quantidade de câmeras" type="number" required min={1} max={999}
          value={draft.quantity || ""} onChange={(event) => change({ quantity: Number(event.target.value) })} /></label>
        <button type="submit">Continuar</button>
      </form>}

      {activeStage === "platform" && <form onSubmit={(event) => { event.preventDefault(); if (draft.platform) next("company"); }}>
        <fieldset><legend>Escolha uma opção</legend>
          {(Object.keys(platformLabels) as Array<keyof typeof platformLabels>).map((platform) =>
            <label key={platform}><input type="radio" name="platform" required checked={draft.platform === platform}
              onChange={() => { change({ platform, method: "automatic" }); setConnectionChoices({}); setProcessing({}); }} /> {platformLabels[platform]}</label>)}
        </fieldset>
        <p>{draft.platform === "cloud" ? "Vamos verificar como seu equipamento pode se conectar à nuvem." :
          "Para monitorar localmente, o computador precisa ficar disponível durante os períodos de monitoramento."}</p>
        {draft.platform === "cloud" && draft.plan === "basic" && <p>Para processamento em nuvem, escolha Equilibrado ou Detalhado na contratação.</p>}
        <button type="submit">Continuar</button>
      </form>}

      {activeStage === "company" && <form onSubmit={(event) => { event.preventDefault(); if (draft.company.trim().length >= 2) next("connect"); }}>
        <label>Nome da empresa<input type="text" autoComplete="organization" required minLength={2} maxLength={160}
          value={draft.company} onChange={(event) => change({ company: event.target.value })} /></label>
        <button type="submit" disabled={draft.company.trim().length < 2}>Continuar</button>
      </form>}

      {activeStage === "connect" && <>
        {!local && <fieldset><legend>Qual equipamento você usa?</legend>
          <label><input type="radio" name="equipment" checked={draft.equipment === "ip_camera"}
            onChange={() => change({ equipment: "ip_camera" })} /> Câmeras IP</label>
          <label><input type="radio" name="equipment" checked={draft.equipment === "dvr_nvr"}
            onChange={() => change({ equipment: "dvr_nvr" })} /> Gravador DVR ou NVR</label>
          <label><input type="radio" name="equipment" checked={draft.equipment === "unknown"}
            onChange={() => change({ equipment: "unknown" })} /> Preciso identificar o equipamento</label>
        </fieldset>}
        <fieldset><legend>Como você quer conectar?</legend>
          <label><input type="radio" name="method" checked={draft.method === "automatic"}
            onChange={() => change({ method: "automatic" })} /> Conexão automática</label>
          <label><input type="radio" name="method" checked={draft.method === "advanced"}
            onChange={() => change({ method: "advanced" })} /> Conexão avançada</label>
        </fieldset>
        {local ? <>
          <p>{draft.method === "automatic" ? "Use a busca da MonitorIA no computador que está na mesma rede das câmeras." :
            "Use o conector existente para os ajustes do equipamento. A configuração de câmera fica no computador."}</p>
          {draft.method === "automatic" && <button type="button" className={styles.textButton}
            onClick={() => change({ method: "advanced" })}>A busca não encontrou todas as câmeras</button>}
        </> : <>
          <p>{draft.method === "automatic" ? "A MonitorIA verifica se o equipamento permite a conexão em nuvem." :
            "Na nuvem, a equipe pode validar conexões compatíveis, como o envio RTMP de equipamentos Intelbras. Uma busca de rede local precisa de um computador no estabelecimento."}</p>
          {draft.method === "automatic" && <button type="button" className={styles.textButton}
            onClick={() => change({ method: "advanced" })}>Ver conexão avançada</button>}
        </>}
        {signedIn && !verified ? <p role="status">Confirme seu e-mail e conclua a verificação da conta antes de continuar.</p> : !verified ? <Link href={login} className={styles.primary} aria-disabled={!local && !draft.equipment}
          onClick={(event) => { if (!local && !draft.equipment) event.preventDefault(); }}>
          {local ? "Entrar para vincular o computador" : "Entrar para continuar a conexão em nuvem"}
        </Link> : !hasSite ? <Link href="/onboarding" className={styles.primary}>Vincular empresa</Link> : local
          ? <Link href="/dashboard/installer/pair" className={styles.primary}>Abrir conexão no computador</Link>
          : cloudAssistant}
        {verified && hasSite && <button type="button" onClick={() => next("cameras")}>Conferir minhas câmeras</button>}
      </>}

      {activeStage === "cameras" && <>
        {cameras.length === 0 && <p>As câmeras aparecem aqui depois de vinculadas à sua conta.</p>}
        {cameras.map((camera) => <article key={camera.id} className={styles.camera}>
          <TrialCameraPreview cameraName={camera.name} assetId={camera.previewId} capturedAt={camera.capturedAt} />
          <div><h2>{camera.name}</h2><p>{camera.siteName}</p><p>{camera.status === "monitoring" ? "Monitorando" :
            camera.connected ? "Conectada" : "Cadastrada · aguardando conexão"}</p>
            {canConfigure && <Link href={`/dashboard/cameras/${camera.id}`}>Nome e estabelecimento</Link>}</div>
        </article>)}
        <div className={styles.actions}>
          <button type="button" onClick={() => next("connect")}>Adicionar outras câmeras</button>
          {hasSite && <button type="button" onClick={() => router.refresh()}>Atualizar lista</button>}
          {canConfigure && connected.length > 0 && <button type="button" onClick={() => next("choose")}>Continuar</button>}
        </div>
      </>}

      {activeStage === "choose" && <>
        {!canConfigure || !connected.length ? <p>Conecte pelo menos uma câmera para continuar.</p> : <>
          <section><h2>Teste gratuito de 24 horas</h2>
            <p>Escolha uma câmera no teste disponível. Você pode continuar no painel durante o teste.</p>
            <Link href="/dashboard/trial" className={styles.primary}>Escolher a câmera para testar</Link></section>
          <section><h2>Planejar 30 dias de monitoramento</h2>
            <p>Escolha os planos por câmera. Esta seleção é uma prévia; não altera o contrato nem ativa cobranças. As condições serão apresentadas pela equipe.</p>
            {connected.map((camera) => {
              const plan = eligiblePlans.find((entry) => entry.code === candidateCommercialChoice(connectionChoices[camera.id], draft.plan, local));
              return <div key={camera.id} className={styles.cameraChoice}>
                <label>{camera.name}<select value={plan?.code ?? "off"} onChange={(event) => {
                  const choice = catalogPlanCode.safeParse(event.target.value);
                  setConnectionChoices((before) => ({ ...before, [camera.id]: choice.data ?? "off" }));
                  if (!choice.data || choice.data === "basic") setProcessing((before) => ({ ...before, [camera.id]: "local" }));
                }}><option value="off">Não monitorar</option>
                  {eligiblePlans.map((entry) => <option key={entry.code} value={entry.code}>{entry.displayName}</option>)}
                </select></label>
                {local && plan && <label>Processamento<select value={plan.cloudEvidenceDays === null ? "local" : processing[camera.id] ?? "local"}
                  onChange={({ currentTarget }) => {
                    const mode = currentTarget.value === "cloud" ? "cloud" : "local";
                    setProcessing((before) => ({ ...before, [camera.id]: mode }));
                  }}>
                  <option value="local">Local</option>{plan.cloudEvidenceDays !== null && <option value="cloud">Nuvem</option>}
                </select></label>}
              </div>;
            })}
            <p aria-live="polite">{selected.length ? `${selected.length} câmera(s) selecionada(s) · valores sob consulta.` : "Selecione as câmeras da contratação."}</p>
            <Link href="/dashboard" className={styles.textButton}>Continuar no painel</Link>
          </section>
        </>}
      </>}

      {storageUnavailable && <p role="status">Este navegador bloqueou o armazenamento da configuração. Ao fechar a página, suas escolhas podem ser perdidas.</p>}
      {stepIndex > 0 && <button type="button" className={styles.textButton}
        onClick={() => next(candidateStage.options[stepIndex - 1])}>Voltar</button>}
    </section>

    {stepIndex >= 3 && <aside className={styles.help} aria-label="Ajuda com a instalação">
      <Link href="/contato" target="_blank" rel="noopener noreferrer">Tirar dúvidas</Link>
      <a href={whatsappUrl} target="_blank" rel="noopener noreferrer">Falar com suporte</a>
      <Link href="/contato" target="_blank" rel="noopener noreferrer">Consultar instalação guiada</Link>
    </aside>}
  </main>;
}
