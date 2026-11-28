import Link from "next/link";
import { createClient } from "@/src/lib/supabase/server";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { protectDashboardLink } from "./commercial";
import { LiveInventory, ProtectValidUntil } from "./central/LiveInventory";
import styles from "./protect.module.css";

export async function ProtectDashboardCard({ organizationId }: { organizationId: string }) {
  const access = await protectDashboardLink(organizationId);
  if (!access) return null;

  let summary = null;
  const now = Date.now();
  if (access.contracted) {
    const supabase = await createClient();
    const [{ data: active, error: activeError }, { data: heartbeats, error: heartbeatError }, { data: incidents, error: incidentError }, { data: installations, error: installationError }] = await Promise.all([
      supabase.from("protect_subscriptions").select("site_id,paid_until").eq("organization_id", organizationId).gt("paid_until", new Date(now).toISOString()),
      supabase.from("protect_installation_health").select("site_id,installation_id,last_sync_at,network").eq("organization_id", organizationId),
      supabase.from("protect_health_incidents").select("site_id").eq("organization_id", organizationId).is("ended_at", null),
      createAdminClient().from("protect_installations").select("id").eq("organization_id", organizationId).is("revoked_at", null),
    ]);
    if (active && heartbeats && incidents && installations && !activeError && !heartbeatError && !incidentError && !installationError) {
      const sites = new Set(active.map(row => row.site_id));
      const interrupted = new Set(incidents.map(row => row.site_id));
      const activeInstallations = new Set(installations.map(row => row.id));
      const current = heartbeats.filter(row => activeInstallations.has(row.installation_id) && sites.has(row.site_id) && Date.parse(row.last_sync_at) + 90_000 > now);
      const healthy = current.filter(row => row.network === "confirmed" && !interrupted.has(row.site_id));
      const healthyInstallations = healthy.map(row => row.installation_id);
      if (healthyInstallations.length) {
        const count = (state: string) => supabase.from("protect_devices").select("device_id", { count: "exact", head: true })
          .eq("organization_id", organizationId).is("removed_at", null).in("installation_id", healthyInstallations).eq("state", state);
        const [connected, absent] = await Promise.all([count("connected"), count("absent")]);
        if (!connected.error && !absent.error) {
          const last = Math.max(...current.map(row => Date.parse(row.last_sync_at)));
          const until = Math.min(...current.map(row => Date.parse(row.last_sync_at) + 90_000), ...active.map(row => Date.parse(row.paid_until)));
          summary = <LiveInventory measuredAt={now} refreshEnabled={false}>
            <ProtectValidUntil until={until} expired={<p>Consulte a Central para atualizar o estado das instalações.</p>}>
              <p>{sites.size} locais com assinatura ativa · {healthy.length} instalações com rede confirmada · {connected.count} conectados · {absent.count} ausentes.</p>
              <p>Última atualização em {new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(last)}.</p>
            </ProtectValidUntil>
          </LiveInventory>;
        }
      }
    }
  }

  return <section className={styles.card}>
    <h2>MonitorIA Protect</h2>
    {access.contracted === false
      ? <p>Acompanhe a conexão das suas maquininhas e receba avisos quando saírem da rede.</p>
      : summary ?? <p>Consulte a Central para confirmar a saúde das instalações.</p>}
    <Link className={styles.primary} href={access.href}>{access.label}</Link>
  </section>;
}
