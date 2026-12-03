import {getManagedBilling} from "@/src/lib/managed-billing";
import { getComputerStorage } from "@/src/lib/computer-storage";
import { Suspense } from "react";
import { StorageLoading } from "./storage-loading";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import {
  formatStorageBytes,
  getOrganizationRetentionUsage,
  retentionPlanLabel,
} from "@/src/lib/retention-data";
import { StorageShell } from "./storage-shell";
import styles from "./storage.module.css";

export const metadata = { title: "Dados armazenados | MonitorIA" };
export const dynamic = "force-dynamic";

function formatDate(value: string | null, timeZone: string) {
  if (!value) return "—";

  return new Intl.DateTimeFormat("pt-BR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(value));
}

export default async function StoragePage() {
  const user = await requireAuthenticatedUser();
  const organization = await getCurrentOrganization(user.id);

  if (!organization) redirect("/onboarding");

  return (
    <StorageShell organizationName={organization.name} userEmail={user.email}>
        <Suspense fallback={<StorageLoading />}>
          <ComputerStorage organizationId={organization.id} />
        </Suspense>
        <Suspense fallback={<StorageLoading />}>
          <StorageDetails organizationId={organization.id} />
        </Suspense>
    </StorageShell>
  );
}

async function StorageDetails({ organizationId }: { organizationId: string }) {
  const managed=await getManagedBilling(organizationId);
  let cameras;
  try { cameras = await getOrganizationRetentionUsage(organizationId); }
  catch { return <section className={styles.explanation} role="status"><div><h2>Armazenamento na MonitorIA</h2><p>Não foi possível consultar os dados agora. Seus arquivos continuam preservados. Recarregue a página para tentar novamente.</p><a href="/dashboard/storage">Tentar novamente</a></div></section>; }

  const totals = cameras.reduce(
    (result, camera) => ({
      events: result.events + camera.retainedEvents,
      savedImages: result.savedImages + camera.longTermAssets,
      temporaryImages: result.temporaryImages + camera.temporaryAssets,
      clips: result.clips + camera.clipAssets,
      bytes: result.bytes + camera.totalBytes,
    }),
    {
      events: 0,
      savedImages: 0,
      temporaryImages: 0,
      clips: 0,
      bytes: 0,
    },
  );

  const longestHistoryDays = cameras.length
    ? Math.max(...cameras.map((camera) => camera.metadataRetentionDays))
    : null;

  return <>
    <div className={styles.headerFact}>
      <span>Armazenamento na MonitorIA · histórico pesquisável</span>
      <strong>{longestHistoryDays === null ? (managed?"Consulte a configuração de cada câmera":"Consulte o plano de cada câmera") : `até ${longestHistoryDays} dias`}</strong>
    </div>
        <section className={styles.summaryGrid} aria-label="Resumo dos dados armazenados">
          <article>
            <span>Acontecimentos salvos</span>
            <strong>{totals.events.toLocaleString("pt-BR")}</strong>
            <small>disponíveis para pesquisa</small>
          </article>
          <article>
            <span>Imagens guardadas</span>
            <strong>{totals.savedImages.toLocaleString("pt-BR")}</strong>
            <small>mantidas conforme o plano</small>
          </article>
          <article>
            <span>Vídeos guardados</span>
            <strong>{totals.clips.toLocaleString("pt-BR")}</strong>
            <small>quando incluídos no plano</small>
          </article>
          <article>
            <span>Tamanho dos arquivos</span>
            <strong>{formatStorageBytes(totals.bytes)}</strong>
            <small>arquivos disponíveis na nuvem</small>
          </article>
        </section>

        <section className={styles.explanation}>
          <div>
            <span>COMO FUNCIONA</span>
            <h2>O que fica salvo</h2>
          </div>
          <p>
            O histórico de acontecimentos continua pesquisável pelo período do
            plano. As imagens principais ficam guardadas para consulta. Outras
            imagens usadas apenas durante a análise são apagadas automaticamente
            depois do prazo indicado em cada câmera.
          </p>
          {!managed?<Link href="/dashboard/plans">Comparar planos</Link>:null}
        </section>

        <section className={styles.cameraSection}>
          <div className={styles.sectionHeading}>
            <div>
              <span>POR FONTE</span>
              <h2>Histórico e arquivos relacionados</h2>
            </div>
            <strong>{cameras.length}</strong>
          </div>

          {cameras.length ? (
            <div className={styles.cameraGrid}>
              {cameras.map((camera) => (
                <article className={styles.cameraCard} key={camera.cameraId}>
                  <div className={styles.cameraHeader}>
                    <div>
                      <span>
                        {camera.sourceKind === "local_recording"
                          ? "Fonte de teste"
                          : "Câmera conectada"}
                        {managed?" · Monitoramento personalizado":` · Plano ${retentionPlanLabel(camera.planCode)}`}
                      </span>
                      <h3>{camera.cameraName}</h3>
                    </div>
                    <strong>{formatStorageBytes(camera.totalBytes)}</strong>
                  </div>

                  <dl className={styles.policyGrid}>
                    <div>
                      <dt>Histórico pesquisável</dt>
                      <dd>{camera.metadataRetentionDays} dias</dd>
                    </div>
                    <div>
                      <dt>Imagens guardadas por acontecimento</dt>
                      <dd>{camera.longTermKeyframes}</dd>
                    </div>
                    <div>
                      <dt>Imagens usadas só durante a análise</dt>
                      <dd>
                        Apagadas após {camera.temporaryFrameDays} dia
                        {camera.temporaryFrameDays === 1 ? "" : "s"}
                      </dd>
                    </div>
                    <div>
                      <dt>Vídeos</dt>
                      <dd>
                        {camera.sourceKind === "local_recording"
                          ? "Arquivo original permanece com você"
                          : camera.clipEnabled
                            ? `Guardados por ${camera.clipRetentionDays ?? 30} dias`
                            : "Não incluídos neste plano"}
                      </dd>
                    </div>
                  </dl>

                  <div className={styles.assetRows}>
                    <div>
                      <span>Acontecimentos</span>
                      <strong>{camera.retainedEvents.toLocaleString("pt-BR")}</strong>
                    </div>
                    <div>
                      <span>Imagens guardadas</span>
                      <strong>{camera.longTermAssets.toLocaleString("pt-BR")}</strong>
                    </div>
                    <div>
                      <span>Imagens temporárias</span>
                      <strong>{camera.temporaryAssets.toLocaleString("pt-BR")}</strong>
                    </div>
                    <div>
                      <span>Vídeos</span>
                      <strong>{camera.clipAssets.toLocaleString("pt-BR")}</strong>
                    </div>
                  </div>

                  <footer>
                    <span>
                      {camera.oldestRetainedAt
                        ? `Primeiro registro disponível: ${formatDate(
                            camera.oldestRetainedAt,
                            camera.timezone,
                          )}`
                        : "Ainda não há registros armazenados"}
                    </span>
                    {camera.nextTemporaryExpiry ? (
                      <span>
                        Próxima limpeza automática: {formatDate(
                          camera.nextTemporaryExpiry,
                          camera.timezone,
                        )}
                      </span>
                    ) : (
                      <span>Sem limpeza pendente</span>
                    )}
                  </footer>
                </article>
              ))}
            </div>
          ) : (
            <div className={styles.emptyState}>
              <strong>Nenhuma fonte disponível</strong>
              <p>
                Conecte uma câmera para acompanhar o histórico e as evidências armazenadas.
              </p>
              <Link href="/dashboard/cameras">Abrir câmeras</Link>
            </div>
          )}
        </section>
  </>;
}

async function ComputerStorage({ organizationId }: { organizationId: string }) {
  let computers;
  try { computers = await getComputerStorage(organizationId); }
  catch { return <section className={styles.cameraSection}><h2>Computadores de monitoramento</h2><p>Não foi possível consultar o espaço livre agora. Tente novamente em instantes.</p></section>; }
  return <section className={styles.cameraSection} aria-label="Armazenamento dos computadores">
    <div className={styles.sectionHeading}><div><span>NO SEU COMPUTADOR</span><h2>Espaço livre para o monitoramento</h2></div></div>
    <p>Esta leitura é do computador que recebe as câmeras. O espaço também é compartilhado com outros programas e arquivos.</p>
    {!computers.length ? <p>Nenhum computador conectado a esta organização.</p> : <div className={styles.cameraGrid}>{computers.map(c => <article key={c.id} className={styles.cameraCard}>
      <h3>{c.name.replace(/^Agent\s+/i, "")}</h3>
      <strong>{c.freeBytes === null ? "Espaço livre não informado" : `${formatStorageBytes(c.freeBytes)} livres`}</strong>
      <p>Última leitura: {formatDate(c.recordedAt, "America/Sao_Paulo")}{!c.recent ? " · Informação desatualizada ou indisponível. Abra a MonitorIA no computador para atualizar." : ""}</p>
      {c.warning && <p role="status">{c.warning === "critical" ? "Espaço crítico" : c.warning === "warning" ? "Pouco espaço livre" : "O espaço livre está ficando baixo"}. Libere espaço em outros arquivos para preservar os vídeos. Não apague a pasta da MonitorIA.</p>}
    </article>)}</div>}
    <p>Os vídeos mantidos no computador dependem dele estar ligado e conectado. O espaço livre não representa o tamanho dos arquivos da MonitorIA. A capacidade total do disco ainda não é informada.</p>
    <Link href="/dashboard/installer">Ver computadores conectados</Link>
  </section>;
}
