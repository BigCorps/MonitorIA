"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BINDING_BLOCK_REASON, bindingReadiness } from "@/src/cloud-assisted/binding-readiness";
import { b64u, openSealedLink } from "@/src/cloud-assisted/sealed-link";
import styles from "./operator-console.module.css";

type Job = {
  id: string;
  operation: string;
  state: string;
  errorCode: string | null;
  createdAt: string;
  result: {
    installationId?: string; agentId?: string; cameraId?: string; runtimeActive?: boolean; connectedCameras?: number;
    verification?: { isolatedFirewall: boolean; persistentMount: boolean; ipc: boolean; backendTls: boolean; paired: boolean | null; camerasRunning: number | null; lastHeartbeatAt: string | null };
    sealedLink?: { epk: string; iv: string; ct: string };
  };
};

export type OperatorRow = {
  id: string; state: string; protocol: string; mode: string; revision: number;
  agentId: string | null; cameraId: string | null;
};

type Progress = { firstImage: boolean; cameraOnline: boolean; agentOnline: boolean; activeProfile: boolean; ready: boolean };

const OPERATION_LABEL: Record<string, string> = {
  provision_rtmp_link: "Preparar na nuvem", provision_rtsp_pull: "Preparar RTSP", verify: "Verificar imagem", start: "Iniciar", stop: "Parar", reveal_link: "Mostrar link",
};
const JOB_STATE: Record<string, string> = {
  queued: "Na fila", claimed: "Em execução na VM", succeeded: "Concluído", failed: "Falhou", expired: "Expirado",
};

async function send(path: string, body?: unknown) {
  const response = await fetch(path, {
    method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(String(data.error ?? response.status));
  return data;
}

export function OperatorActions({ row, provisionerEnabled, rtspEnabled }: { row: OperatorRow; provisionerEnabled: boolean; rtspEnabled: boolean }) {
  const router = useRouter();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [currentRequest, setCurrentRequest] = useState<{ state: string; revision: number } | null>(null);
  const commandLock = useRef(false);
  const autoValidatedRevision = useRef<number | null>(null);
  const [binding, setBinding] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [rtspUrl, setRtspUrl] = useState("");
  const revealKey = useRef<{ jobId: string; key: CryptoKey } | null>(null);
  const awaitingJob = useRef<{ id: string; label: string } | null>(null);
  const base = `/api/admin/cloud-assisted/${row.id}`;

  const refresh = useCallback(async () => {
    if (!provisionerEnabled) return;
    try {
      const data = await send(`${base}/provisioner`);
      setJobs(data.jobs ?? []);
      setBinding(data.binding ?? null);
      setProgress(data.progress ?? null);
      setCurrentRequest(data.request ?? null);
    } catch {
      setMessage("Não foi possível carregar o histórico da VM.");
    }
  }, [base, provisionerEnabled]);

  useEffect(() => { void refresh(); }, [refresh]);
  const active = jobs.some((job) => job.state === "queued" || job.state === "claimed");
  useEffect(() => {
    if (!provisionerEnabled || (!active && (currentRequest?.state ?? row.state) !== "validando")) return;
    const timer = setInterval(() => void refresh(), active ? 5000 : 15000);
    return () => clearInterval(timer);
  }, [active, currentRequest?.state, row.state, provisionerEnabled, refresh]);

  // Only attempt the existing authoritative transition when all prerequisites
  // are true. Never promote locally or repeatedly write pending revisions.
  useEffect(() => {
    if (currentRequest?.state !== "validando" || progress?.ready !== true ||
        busy || active || commandLock.current ||
        autoValidatedRevision.current === currentRequest.revision) return;
    autoValidatedRevision.current = currentRequest.revision;
    commandLock.current = true;
    setBusy(true);
    void (async () => {
      try {
        const data = await send(base, { action: "validate", revision: currentRequest.revision });
        if (data.state === "pronto") setMessage("Conexão validada. Perfil e imagem confirmados.");
        else setMessage("Validação ainda pendente; confira os indicadores abaixo.");
        await refresh();
        router.refresh();
      } catch {
        setMessage("Não foi possível concluir a validação automática. Use Revalidar.");
      } finally {
        commandLock.current = false;
        setBusy(false);
      }
    })();
  }, [currentRequest, progress, busy, active, base, refresh, router]);

  // O POST apenas enfileira. Mostrar o resultado assinado pela VM quando
  // o GET retornar o estado terminal, em vez de manter "solicitado" para sempre.
  useEffect(() => {
    const pending = awaitingJob.current;
    if (!pending) return;
    const item = jobs.find((candidate) => candidate.id === pending.id);
    if (!item) return;
    if (item.state === "succeeded") {
      setMessage(`${pending.label}: concluído na VM.`);
      awaitingJob.current = null;
    } else if (item.state === "failed" || item.state === "expired") {
      setMessage(`${pending.label}: ${JOB_STATE[item.state] ?? item.state}${item.errorCode ? ` (${item.errorCode})` : ""}.`);
      awaitingJob.current = null;
    } else {
      setMessage(`${pending.label}: ${JOB_STATE[item.state] ?? item.state}.`);
    }
  }, [jobs]);

  // Provisionamento roda o prepare no banco (estado/revisão mudam): recarrega a linha ao terminar.
  const watching = useRef(new Set<string>());
  useEffect(() => {
    for (const item of jobs) {
      if (item.operation !== "provision_rtmp_link" && item.operation !== "provision_rtsp_pull") continue;
      if (item.state === "queued" || item.state === "claimed") watching.current.add(item.id);
      else if (watching.current.has(item.id)) { watching.current.clear(); location.reload(); return; }
    }
  }, [jobs]);

  // Decifra o link localmente assim que o job de revelação concluir; a chave privada não é exportável.
  useEffect(() => {
    const pending = revealKey.current;
    const job = pending && jobs.find((item) => item.id === pending.jobId);
    if (!pending || !job || job.state === "queued" || job.state === "claimed") return;
    revealKey.current = null;
    if (job.state !== "succeeded" || !job.result.sealedLink) { setMessage("A VM não liberou o link."); return; }
    openSealedLink(pending.key, job.id, job.result.sealedLink).then(setLink, () => setMessage("Falha ao abrir o link cifrado."));
  }, [jobs]);

  async function run(label: string, action: () => Promise<unknown>) {
    if (commandLock.current) return;
    commandLock.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await action();
      setMessage(`${label}: solicitado.`);
      await refresh();
    } catch (error) {
      setMessage(`${label}: ${(error as Error).message}`);
    } finally {
      commandLock.current = false;
      setBusy(false);
    }
  }

  const legacy = (action: string, extra: Record<string, unknown> = {}) => run(action, () => send(base, { action, revision: currentRequest?.revision ?? row.revision, ...extra }).then(() => location.reload()));
  const job = (operation: string, extra: Record<string, unknown> = {}) =>
    run(OPERATION_LABEL[operation] ?? operation, async () => {
      const data = await send(`${base}/provisioner`, { operation, ...extra });
      if (typeof data.jobId !== "string") throw new Error("job_id_missing");
      awaitingJob.current = { id: data.jobId, label: OPERATION_LABEL[operation] ?? operation };
    });

  async function reveal() {
    await run("Mostrar link", async () => {
      const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
      const publicKey = b64u(await crypto.subtle.exportKey("raw", pair.publicKey));
      const data = await send(`${base}/provisioner`, { operation: "reveal_link", recipientPublicKey: publicKey });
      if (typeof data.jobId !== "string") throw new Error("job_id_missing");
      revealKey.current = { jobId: data.jobId, key: pair.privateKey };
      awaitingJob.current = { id: data.jobId, label: "Mostrar link" };
    });
  }

  const latest = (operation: string) => jobs.find((item) => item.operation === operation && item.state === "succeeded");
  const provisioned = latest("provision_rtsp_pull") ?? latest("provision_rtmp_link");
  const verified = latest("verify");
  const evidence = verified?.result.verification;
  // Most recent successful VM observation, including a later stop.
  const runtimeObservation = jobs.find(item => item.state === "succeeded" &&
    ["start", "stop", "verify", "provision_rtmp_link", "provision_rtsp_pull"].includes(item.operation) &&
    typeof item.result.runtimeActive === "boolean");
  const runtimeActive = runtimeObservation?.result.runtimeActive === true;
  const waitingForValidation = (currentRequest?.state ?? row.state) === "validando";
  // IDs para o vínculo vêm só do banco; a VM é evidência e, se divergir, bloqueia.
  const readiness = bindingReadiness({ state: row.state, candidate: binding, provisioned: provisioned?.result, verified: verified?.result });
  const canBind = readiness.ok;
  const hasInstallation = ["conectando", "validando", "pronto"].includes(row.state);
  const isCloudRtmp = row.mode === "cloud_assisted" && row.protocol === "rtmp";
  const isCloudRtsp = row.mode === "cloud_assisted" && row.protocol === "rtsp";

  function bind() {
    if (!window.confirm("Confirme: a VM comprovou isolamento, saída restrita, segredos locais e imagem. A reconexão da câmera também foi verificada (desligar/religar)?")) return;
    if (!readiness.ok) return;
    void legacy("bind", { agentId: readiness.agentId, cameraId: readiness.cameraId, verification: { isolatedRuntime: true, defaultDenyEgress: true, localSecrets: true, protocolProbePassed: true, reconnectPassed: true } });
  }

  return (
    <div className={styles.actions}>
      <div className={styles.buttons}>
        {row.state === "aguardando" && <button disabled={busy} onClick={() => void legacy("diagnose")}>Iniciar diagnóstico</button>}
        {row.state === "diagnosticando" && row.protocol === "other" && <button disabled={busy} onClick={() => void legacy("qualify", { protocol: "rtmp" })}>Qualificar RTMP</button>}
        {row.state === "diagnosticando" && row.protocol === "other" && rtspEnabled && <button disabled={busy} onClick={() => void legacy("qualify", { protocol: "rtsp" })}>Qualificar RTSP</button>}
        {provisionerEnabled && isCloudRtmp && ["diagnosticando", "conectando"].includes(row.state) && (
          <button disabled={busy || active} onClick={() => void job("provision_rtmp_link", { revision: row.revision })}>Preparar na nuvem</button>
        )}
        {provisionerEnabled && rtspEnabled && isCloudRtsp && ["diagnosticando", "conectando"].includes(row.state) && !latest("provision_rtsp_pull") && (
          <div className={styles.secret}>
            <p>RTSP externo autorizado (usuário e senha, se houver). O endereço será cifrado antes do job; nunca será exibido no histórico.</p>
            <input type="password" autoComplete="off" spellCheck={false} aria-label="URL RTSP privada"
              value={rtspUrl} placeholder="rtsp://servidor-publico:554/caminho"
              disabled={busy || active} onChange={(event) => setRtspUrl(event.target.value)} />
            <button disabled={busy || active || !rtspUrl} onClick={() => {
              const sourceUrl = rtspUrl;
              setRtspUrl("");
              void job("provision_rtsp_pull", { revision: row.revision, sourceUrl });
            }}>Preparar RTSP na VM</button>
          </div>
        )}
        {provisionerEnabled && hasInstallation && (
          <>
            <button disabled={busy || active} onClick={() => void job("verify")}>Verificar imagem</button>
            {isCloudRtmp && <button disabled={busy || active} onClick={() => void reveal()}>Mostrar link da câmera</button>}
            <button disabled={busy || active || runtimeActive} onClick={() => void job("start")}>{runtimeActive ? "VM iniciada" : "Iniciar"}</button>
            <button disabled={busy || active} onClick={() => window.confirm("Parar apenas esta instalação?") && void job("stop")}>Parar</button>
          </>
        )}
        {canBind && <button disabled={busy} onClick={bind}>Confirmar vínculo</button>}
        {provisionerEnabled && row.state === "conectando" && !readiness.ok && (
          <small className={styles.message}>Vínculo: {BINDING_BLOCK_REASON[readiness.reason] ?? "aguardando evidências."}</small>
        )}
        {["validando", "pronto"].includes(currentRequest?.state ?? row.state) && <button disabled={busy || active} onClick={() => void legacy("validate")}>Revalidar</button>}
      </div>
      {message && <p className={styles.message} role="status">{message}</p>}
      {waitingForValidation && (
        <div aria-live="polite">
          <p className={styles.message}>{!progress ? "Consultando a prontidão da câmera…" :
            !progress.agentOnline ? "Aguardando comunicação com a VM." :
            !progress.firstImage ? "Câmera vinculada; aguardando a primeira imagem. Verifique o vídeo se a espera persistir." :
            !progress.activeProfile ? "Primeira imagem recebida; aguardando configuração do perfil e das zonas." :
            !progress.cameraOnline ? "Perfil configurado; aguardando câmera online." :
            progress.ready ? "Imagem e perfil confirmados; concluindo validação." :
            "Aguardando os demais requisitos da validação."}</p>
          {progress && <ul className={styles.evidence} aria-label="Prontidão atual da câmera">
            <li data-ok={progress.agentOnline}>Comunicação com a VM</li>
            <li data-ok={progress.firstImage}>Primeira imagem armazenada</li>
            <li data-ok={progress.cameraOnline}>Câmera online</li>
            <li data-ok={progress.activeProfile}>Perfil inteligente ativo</li>
          </ul>}
        </div>
      )}
      {link && (
        <div className={styles.secret}>
          <p>Link exclusivo desta câmera. Envie apenas ao cliente pelo canal combinado; não cole em chats de grupo.</p>
          <input readOnly value={link} onFocus={(event) => event.currentTarget.select()} aria-label="Link RTMP da câmera" />
          <button onClick={() => { void navigator.clipboard.writeText(link); }}>Copiar</button>
          <button onClick={() => setLink(null)}>Ocultar</button>
        </div>
      )}
      {evidence && (
        <ul className={styles.evidence} aria-label="Evidências da última verificação">
          <li data-ok={evidence.isolatedFirewall}>Isolamento de rede</li>
          <li data-ok={evidence.persistentMount}>Volume dedicado</li>
          <li data-ok={evidence.ipc}>Agent respondendo</li>
          <li data-ok={evidence.backendTls}>Saída MonitorIA</li>
          <li data-ok={evidence.paired === true}>Agent pareado</li>
          <li data-ok={(verified?.result.connectedCameras ?? 0) > 0}>Câmera recebida</li>
        </ul>
      )}
      {jobs.length > 0 && (
        <ol className={styles.jobs}>
          {jobs.slice(0, 5).map((item) => (
            <li key={item.id}>
              {OPERATION_LABEL[item.operation] ?? item.operation} · {JOB_STATE[item.state] ?? item.state}
              {item.errorCode ? ` · ${item.errorCode}` : ""}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
