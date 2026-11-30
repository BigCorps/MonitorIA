"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { startVipMosaicTrialAction } from "./actions";
import { issueMosaicSetupCode } from "./mosaic-actions";
import styles from "./vip-onboarding.module.css";

const steps = ["Instalar", "Parear", "Autorizar DVR", "Configurar quadros", "Iniciar teste"];

export function MosaicInstallation({ organization, paired, groupId, canStart, deadline, diagnostics, error }: {
  organization: string;
  paired: boolean;
  groupId: string | null;
  canStart: boolean;
  deadline: string | null;
  diagnostics: { observing?: boolean; reconfirm?: boolean; revoked?: boolean; gpu?: string; processed?: number;
    clipsRendered?: number; pendingBatches?: number; eventsDelivered?: number; lastFrameAgeMs?: number | null;
    authorizationIssue?: string; segmentsDiscarded?: { gap?: number; unavailable?: number } } | null;
  error?: string;
}) {
  const [state, action, pending] = useActionState(issueMosaicSetupCode, null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [windowAuthorized, setWindowAuthorized] = useState(false);
  const router = useRouter();
  const configured = !!groupId;
  const current = configured ? 4 : paired ? (windowAuthorized ? 3 : 2) : state?.code ? 1 : 0;
  const progress = current * 20;

  return (
    <main className={styles.page}>
      <header className={styles.topbar}>
        <Link href="/vip/onboarding" className={styles.brand}>
          <img src="/vip-favicon.svg" alt="" width={28} height={28} />
          <span>Monitor<em>IA</em></span><b>VIP</b>
        </Link>
        <div className={styles.topMeta}>
          <span>{organization}</span><strong>Mosaico</strong>
          <form action="/auth/signout" method="post">
            <button className={styles.switchAccount} type="submit">Sair / trocar conta</button>
          </form>
        </div>
      </header>
      <div className={styles.shell}>
        <div className={styles.content}>
          <section className={styles.nextAction}>
            <div><span>IMPLANTAÇÃO ACOMPANHADA</span><h1>MonitorIA VIP Mosaico</h1>
              <p>Use a janela do DVR para configurar até seis câmeras para o teste.</p></div>
          </section>
          <section className={styles.progressCard} aria-label="Progresso da implantação">
            <div className={styles.progressHeading}>
              <div><span>ETAPA ATUAL</span><strong>{steps[current]}</strong></div>
              <div className={styles.progressTrack}><i style={{ width: `${progress}%` }} /></div>
            </div>
            <div className={styles.steps} style={{ gridTemplateColumns: "repeat(5, minmax(76px, 1fr))" }}>
              {steps.map((label, index) => (
                <div key={label} aria-current={current === index ? "step" : undefined}
                  data-current={current === index} data-complete={index < current}>
                  <span>{index < current ? "✓" : index + 1}</span><small>{label}</small>
                </div>
              ))}
            </div>
          </section>
          <section className={styles.workSurface}>
            <div className={styles.workSection}>
              <div className={styles.sectionHeading}>
                <h2>{steps[current]}</h2>
                <p>A instalação, o pareamento e a configuração não iniciam os 60 minutos.</p>
              </div>
              {!paired && <div className={styles.installGrid}>
                <div><h3>1. Instale a MonitorIA VIP Mosaico</h3><p>Use o instalador assinado que você recebeu.</p>
                  <form action={action}>
                    <button className={styles.primaryButton} type="submit" disabled={pending}>
                      {pending ? "Gerando código…" : state?.code ? "Gerar outro código" : "Já instalei a MonitorIA VIP Mosaico"}
                    </button>
                  </form>
                </div>
                <div><h3>2. Pareie o aplicativo</h3><p>Abra o aplicativo e cole o código de uso único.</p>
                  {state && <p role="status">{state.message}</p>}
                  {state?.code && <div className={styles.mosaicPairingCode}>
                    <code>{state.code}</code>
                    <button type="button" className={styles.secondaryButton} data-copied={copiedCode === state.code}
                      onClick={async () => {
                        try { await navigator.clipboard.writeText(state.code!); setCopiedCode(state.code!); }
                        catch { setCopiedCode(null); }
                      }}>{copiedCode === state.code ? "Copiado" : "Copiar código"}</button>
                  </div>}
                  {state?.code && <button className={styles.secondaryButton} type="button" onClick={() => router.refresh()}>Verificar pareamento</button>}
                </div>
              </div>}
              {paired && !configured && <div className={styles.installGrid}>
                <div><h3>3. Autorize a janela do DVR</h3><p>Deixe o mosaico fixo, sem alternar páginas. No aplicativo, selecione a janela do DVR e autorize a captura.</p>
                  {!windowAuthorized && <button className={styles.secondaryButton} type="button" onClick={() => setWindowAuthorized(true)}>Já autorizei a janela</button>}
                </div>
                <div><h3>4. Configure os quadros</h3><p>Carregue as câmeras, associe cada quadro ao canal correto e confirme o grupo no editor.</p>
                  <button className={styles.secondaryButton} type="button" onClick={() => router.refresh()}>Verificar grupo</button>
                </div>
              </div>}
              <div className={styles.readyToStart}>
                <h3>5. Inicie o teste de 60 minutos</h3>
                {error && <p role="alert">{error}</p>}
                {diagnostics && <details className={styles.mosaicDiagnostics}>
                  <summary>Diagnóstico da instalação</summary>
                  <p>{diagnostics.authorizationIssue ? "A instalação relatou uma falha de autorização."
                    : diagnostics.revoked || diagnostics.reconfirm ? "A captura exige nova confirmação no aplicativo."
                    : diagnostics.observing ? "A instalação está recebendo imagens verificadas." : "A instalação aguarda imagens válidas."}</p>
                  <p>{diagnostics.gpu === "warp" ? "Captura por software (WARP)." : diagnostics.gpu === "hardware" ? "Captura com aceleração gráfica." : "Dispositivo gráfico ainda não informado."}</p>
                  <dl>
                    <dt>Quadros processados</dt><dd>{diagnostics.processed ?? 0}</dd>
                    <dt>Intervalos descartados por atraso</dt><dd>{diagnostics.segmentsDiscarded?.gap ?? 0}</dd>
                    <dt>Vídeos gerados</dt><dd>{diagnostics.clipsRendered ?? 0}</dd>
                    <dt>Lotes pendentes</dt><dd>{diagnostics.pendingBatches ?? 0}</dd>
                    <dt>Entregas confirmadas</dt><dd>{diagnostics.eventsDelivered ?? 0}</dd>
                  </dl>
                  <button className={styles.secondaryButton} type="button" onClick={() => router.refresh()}>Atualizar diagnóstico</button>
                </details>}
                {canStart && <form action={startVipMosaicTrialAction}>
                  <input type="hidden" name="group_id" value={groupId ?? ""} />
                  <p><label><input type="checkbox" name="capture_confirmed" required /> Conferi uma prévia atual de todos os quadros no aplicativo. A janela do DVR continua autorizada e o mosaico está fixo.</label></p>
                  <button className={styles.primaryButton} type="submit">Iniciar teste de 60 minutos</button>
                </form>}
                {!canStart && (deadline ? <>
                  <p>{Date.parse(deadline) > Date.now()
                    ? "Teste em andamento. No aplicativo, clique em Carregar câmeras da MonitorIA, confirme o grupo atual e inicie o monitoramento do mosaico fixo."
                    : "O período de captura do teste terminou."}</p>
                  <Link href="/dashboard/events">Ver acontecimentos e evidências</Link>
                </> : <p>{configured ? "Grupo confirmado. Aguardando a liberação operacional desta instalação."
                  : "Confirme o grupo no aplicativo antes de iniciar o teste."}</p>)}
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
