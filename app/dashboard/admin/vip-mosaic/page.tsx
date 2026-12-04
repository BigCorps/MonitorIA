import { notFound } from "next/navigation";
import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { AdminShell } from "../admin-shell";
import { VipMosaicPairingForm } from "./pairing-form";
import { VipMosaicCapacityForm, type MosaicCapacityFields } from "./capacity-form";
import styles from "../admin.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Pilotos VIP Mosaico · MonitorIA" };

const usd = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD", minimumFractionDigits: 4 });

export default async function VipMosaicAdminPage() {
  if (process.env.MONITORIA_VIP_MOSAIC_ADMIN_ENABLED !== "true") notFound();
  const operator = await requireInternalOperator();
  const db = createAdminClient();
  const { data, error } = await db.from("vip_mosaic_pilot_overview")
    .select("organization_id,enabled,camera_limit,starts_at,ends_at,configured_groups,configured_cameras,calls_recorded,unknown_cost_calls,budget_usd,measured_usd,held_usd")
    .order("starts_at", { ascending: false }).limit(100);
  const pilots = data ?? [];
  const managed = await db.from("vip_mosaic_managed_policies")
    .select("organization_id,revision,agent_id,mode,state,camera_limit,group_camera_limit,group_limit,duration_minutes,health_grace_seconds,budget_usd,window_start,window_end");
  const policies = new Map((managed.data ?? []).map((row) => [String(row.organization_id), row as MosaicCapacityFields]));
  const evidenceEnabled = process.env.MONITORIA_VIP_MOSAIC_EVIDENCE_ENABLED === "true";
  const evidence = evidenceEnabled && pilots.length
    ? await db.from("vip_mosaic_submission_overview").select("organization_id,analyzed,needs_review")
      .in("organization_id", pilots.map(({ organization_id }) => organization_id))
    : null;
  const counts = new Map((evidence?.data ?? []).map((row) => [String(row.organization_id), row]));
  const groupDiagnostics = pilots.length
    ? await db.from("vip_mosaic_group_diagnostics")
      .select("group_id,organization_id,revision,received_at,report,group:vip_mosaic_groups!inner(revision,active)")
      .in("organization_id", pilots.map(({ organization_id }) => organization_id)).eq("group.active", true)
    : null;
  const now = Date.now();
  const pairingOrganizations = pilots.filter((pilot) =>
    pilot.enabled && (policies.has(String(pilot.organization_id))
      ? Date.parse(policies.get(String(pilot.organization_id))!.window_end) > now
      : Date.parse(pilot.starts_at) <= now && Date.parse(pilot.ends_at) > now)
  ).map((pilot) => String(pilot.organization_id));

  return (
    <AdminShell admin={{ email: operator.email }} active="operations" eyebrow="PILOTOS VIP"
      title="Mosaico" description="Configuração, chamadas registradas e orçamento dos pilotos.">
      <section className={styles.panel}>
        {evidence?.error && <p role="alert">O estado dos lotes está indisponível.</p>}
        {error ? <p role="alert">Os dados dos pilotos estão indisponíveis.</p> : !pilots.length ? (
          <p>Nenhum piloto configurado.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead><tr>
                <th>Organização</th><th>Estado do piloto</th><th>Grupos</th><th>Câmeras cadastradas</th>
                {evidenceEnabled && <><th>Lotes analisados</th><th>Lotes a revisar</th></>}
                <th>Chamadas</th><th>Sem custo confirmado</th><th>Custo confirmado</th><th>Em reserva</th><th>Orçamento</th>
              </tr></thead>
              <tbody>
                {pilots.map((pilot) => {
                  const policy = policies.get(String(pilot.organization_id));
                  const active = pilot.enabled && Date.parse(pilot.starts_at) <= now && Date.parse(pilot.ends_at) > now;
                  return <tr key={pilot.organization_id}>
                    <td>{pilot.organization_id}</td>
                    <td>{!pilot.enabled ? "Desabilitado" : policy ? ({ draft: "Configuração", active: "Ativa", paused: "Pausada", ended: "Encerrada" }[policy.state] ?? policy.state) : active ? "Autorizado" : "Fora do período"}</td>
                    <td>{pilot.configured_groups}</td><td>{pilot.configured_cameras} / {pilot.camera_limit}</td>
                    {evidenceEnabled && <>
                      <td>{evidence?.error ? "—" : (counts.get(String(pilot.organization_id))?.analyzed ?? 0)}</td>
                      <td>{evidence?.error ? "—" : (counts.get(String(pilot.organization_id))?.needs_review ?? 0)}</td>
                    </>}
                    <td>{pilot.calls_recorded}</td><td>{pilot.unknown_cost_calls}</td>
                    <td>{usd.format(Number(pilot.measured_usd))}</td><td>{usd.format(Number(pilot.held_usd))}</td>
                    <td>{usd.format(Number(pilot.budget_usd))}</td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className={styles.panel}>
        <h2>Autorizações do Mosaico</h2>
        <p>A autorização vale para o projeto e pode ser restrita a uma instalação. Reduzir a capacidade preserva os mapas e o histórico.</p>
        {managed.error ? <p role="alert">As autorizações estão indisponíveis.</p> : pilots.map((pilot) => {
          const organization = String(pilot.organization_id);
          const defaults = policies.get(organization) ?? {
            revision: "", agent_id: null, mode: "homologation", state: "draft",
            camera_limit: Math.min(6, pilot.camera_limit), group_camera_limit: Math.min(6, pilot.camera_limit),
            group_limit: 1, duration_minutes: 60, health_grace_seconds: 60, budget_usd: Number(pilot.budget_usd),
            window_start: pilot.starts_at, window_end: pilot.ends_at,
          };
          return <VipMosaicCapacityForm key={defaults.revision || organization} organization={organization} defaults={defaults} />;
        })}
      </section>
      <section className={styles.panel}>
        <h2>Diagnóstico por grupo</h2>
        {groupDiagnostics?.error && <p role="alert">Os diagnósticos estão indisponíveis.</p>}
        {groupDiagnostics?.data?.map((item) => {
          const report = item.report as {
            version?: string;
            resolutions?: Record<string, { width: number; height: number }>;
            cameraSamples?: { cameraId: string; status: string; motionPercent: number }[];
            gpu?: string; received?: number; processed?: number; dropped?: number; pendingBatches?: number;
            cpuMicroseconds?: number; residentBytes?: number; freeDiskBytes?: number | null;
            timings?: Record<string, { count: number; p95Ms: number }>;
          };
          const group = item.group as unknown as { revision: string };
          if (!report.cameraSamples?.length || item.revision !== group.revision) return null;
          const status: Record<string, string> = { available: "Disponível", black: "Sem sinal", stale: "Imagem sem atualização",
            unverified: "Identidade incerta", layout_changed: "Quadro alterado" };
          return <details key={item.group_id}>
            <summary>{item.group_id} · {report.cameraSamples.length} câmeras · {report.version}</summary>
            <p>Recebido em {new Date(item.received_at).toLocaleString("pt-BR", { timeZone: "UTC" })} UTC</p>
            {report.timings && <details>
              <summary>Desempenho da captura</summary>
              <dl>
                <dt>GPU</dt><dd>{report.gpu === "warp" ? "WARP" : report.gpu === "hardware" ? "Hardware" : "Indisponível"}</dd>
                <dt>Quadros recebidos / processados / descartados</dt><dd>{report.received} / {report.processed} / {report.dropped}</dd>
                <dt>Lotes pendentes</dt><dd>{report.pendingBatches}</dd>
                <dt>CPU acumulada do processo</dt><dd>{((report.cpuMicroseconds ?? 0) / 1e6).toFixed(1)} s</dd>
                <dt>Memória residente</dt><dd>{Math.round((report.residentBytes ?? 0) / 2 ** 20)} MiB</dd>
                <dt>Disco livre</dt><dd>{report.freeDiskBytes == null ? "Indisponível" : `${Math.round(report.freeDiskBytes / 2 ** 20)} MiB`}</dd>
              </dl>
              <ul>{Object.entries(report.timings).map(([name, entry]) =>
                <li key={name}>{name} · p95 {entry.p95Ms} ms · {entry.count} amostras</li>)}</ul>
            </details>}
            <ul>{report.cameraSamples.map((camera) => <li key={camera.cameraId}>
              {camera.cameraId} · {status[camera.status] ?? camera.status} · {camera.motionPercent.toLocaleString("pt-BR")}%
              {report.resolutions?.[camera.cameraId] && ` · ${report.resolutions[camera.cameraId]!.width} × ${report.resolutions[camera.cameraId]!.height} px`}
            </li>)}</ul>
          </details>;
        })}
      </section>
      {process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED === "true" && pairingOrganizations.length > 0 && (
        <section className={styles.panel}>
          <VipMosaicPairingForm organizations={pairingOrganizations} />
        </section>
      )}
    </AdminShell>
  );
}
