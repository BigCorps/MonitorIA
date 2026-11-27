import { notFound } from "next/navigation";
import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { AdminShell } from "../admin-shell";
import { VipMosaicPairingForm } from "./pairing-form";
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
  const evidenceEnabled = process.env.MONITORIA_VIP_MOSAIC_EVIDENCE_ENABLED === "true";
  const evidence = evidenceEnabled && pilots.length
    ? await db.from("vip_mosaic_submission_overview").select("organization_id,analyzed,needs_review")
      .in("organization_id", pilots.map(({ organization_id }) => organization_id))
    : null;
  const counts = new Map((evidence?.data ?? []).map((row) => [String(row.organization_id), row]));
  const now = Date.now();
  const pairingOrganizations = pilots.filter((pilot) =>
    pilot.enabled && Date.parse(pilot.starts_at) <= now && Date.parse(pilot.ends_at) > now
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
                  const active = pilot.enabled && Date.parse(pilot.starts_at) <= now && Date.parse(pilot.ends_at) > now;
                  return <tr key={pilot.organization_id}>
                    <td>{pilot.organization_id}</td>
                    <td>{!pilot.enabled ? "Desabilitado" : active ? "Autorizado" : "Fora do período"}</td>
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
      {process.env.MONITORIA_VIP_MOSAIC_PAIRING_ENABLED === "true" && pairingOrganizations.length > 0 && (
        <section className={styles.panel}>
          <VipMosaicPairingForm organizations={pairingOrganizations} />
        </section>
      )}
    </AdminShell>
  );
}
