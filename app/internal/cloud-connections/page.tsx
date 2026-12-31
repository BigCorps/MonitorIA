import { liteRouting } from "@/src/lib/android-lite";
import Link from "next/link";
import { notFound } from "next/navigation";
import { isCloudAssistedBackendActive } from "@/src/cloud-assisted/activation";
import { principal } from "@/src/cloud-assisted/http";
import { provisionerConfig } from "@/src/cloud-assisted/provisioner-protocol";
import { OperatorActions } from "./operator-actions";
import {
  cloudOperatorStateLabel,
  summarizeCloudOperatorQueue,
} from "@/src/cloud-assisted/operator-queue";
import { createAdminClient } from "@/src/lib/supabase/admin";
import styles from "./operator-console.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Central de Conexões em Nuvem | MonitorIA" };

type RequestRow = {
  id: string;
  organization_id: string;
  site_id: string;
  mode: string;
  protocol: string;
  resolved_protocol: string | null;
  state: string;
  revision: number;
  agent_id: string | null;
  camera_id: string | null;
  created_at: string;
  updated_at: string;
};

function dateLabel(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return "Sem registro";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(value));
}

/**
 * Gate de operador: aplica o mesmo controle que a API interna existente:
 * auth.getUser() + MFA atual no banco + e-mail confirmado + allowlist.
 * A consulta service_role só ocorre depois da autorização.
 */
export default async function CloudConnectionsOperatorPage() {
  if (!isCloudAssistedBackendActive()) notFound();
  const actor = await principal(true);
  if (actor.response) notFound();

  const provisionerEnabled = provisionerConfig() !== null;
  const admin = createAdminClient();
  const { data, error } = await admin.from("cloud_assisted_requests")
    .select("id,organization_id,site_id,mode,protocol,resolved_protocol,state,revision,agent_id,camera_id,created_at,updated_at")
    .order("updated_at", { ascending: false })
    .limit(100);

  if (error) throw new Error("cloud_operator_queue_unavailable");
  const requests = (data ?? []) as RequestRow[];
  const summary = summarizeCloudOperatorQueue(requests);
  const organizationIds = [...new Set(requests.map(row => row.organization_id))];
  const siteIds = [...new Set(requests.map(row => row.site_id))];

  const [organizations, sites, contacts] = await Promise.all([
    organizationIds.length
      ? admin.from("organizations").select("id,name").in("id", organizationIds)
      : Promise.resolve({ data: [], error: null }),
    siteIds.length
      ? admin.from("sites").select("id,name").in("id", siteIds)
      : Promise.resolve({ data: [], error: null }),
    requests.length
      ? admin.rpc("list_cloud_assisted_whatsapps", { p_request_ids: requests.map(row => row.id) })
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (organizations.error || sites.error || contacts.error) throw new Error("cloud_operator_context_unavailable");
  const orgNames = new Map((organizations.data ?? []).map(row => [String(row.id), String(row.name)]));
  const siteNames = new Map((sites.data ?? []).map(row => [String(row.id), String(row.name)]));
  const whatsappByRequest = new Map<string, string>((contacts.data ?? []).map(
    (row: { request_id: string; whatsapp_e164: string }) => [
      String(row.request_id), String(row.whatsapp_e164),
    ],
  ));

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div>
          <span className={styles.eyebrow}>MONITORIA · OPERAÇÃO INTERNA</span>
          <h1>Conexões em Nuvem</h1>
          <p>Acompanhe e conecte clientes sem computador. As ações viram jobs assinados executados pela VM; nenhuma tela abre SSH ou mostra credenciais.</p>
          {!provisionerEnabled && <p className={styles.note}>Provisionador da VM desligado neste ambiente: ações de VM ficam ocultas.</p>}
        </div>
        {liteRouting()&&<Link href="/dashboard/admin/android-lite" className={styles.refresh}>Câmeras pelo Android</Link>}
        <Link href="/internal/cloud-connections" className={styles.refresh}>Atualizar solicitações</Link>
      </header>

      <section className={styles.metrics} aria-label="Resumo das solicitações">
        <article><span>Solicitações na lista</span><strong>{summary.total}</strong></article>
        <article><span>Aguardando atendimento</span><strong>{summary.pending}</strong></article>
        <article><span>Em andamento</span><strong>{summary.inProgress}</strong></article>
        <article><span>Conexão pronta</span><strong>{summary.ready}</strong></article>
      </section>

      <section className={styles.panel}>
        <div className={styles.panelHeading}>
          <h2>Fila de instalações</h2>
          <span>Últimas 100 solicitações</span>
        </div>
        {requests.length === 0 ? (
          <p className={styles.empty}>Nenhuma solicitação encontrada.</p>
        ) : (
          <div className={styles.tableScroll}>
            <table>
              <thead><tr>
                <th scope="col">Cliente / local</th>
                <th scope="col">Método</th>
                <th scope="col">Andamento</th>
                <th scope="col">Vínculo</th>
                <th scope="col">Atualizado</th>
                <th scope="col">Ações</th>
              </tr></thead>
              <tbody>
                {requests.map(row => (
                  <tr key={row.id}>
                    <td>
                      <strong>{orgNames.get(row.organization_id) ?? "Organização não identificada"}</strong>
                      <small>{siteNames.get(row.site_id) ?? "Local não identificado"}</small>
                      {whatsappByRequest.has(row.id) ? (
                        <a className={styles.whatsapp} target="_blank" rel="noopener noreferrer"
                          href={`https://wa.me/${whatsappByRequest.get(row.id)!.replace(/\D/g, "")}?text=${encodeURIComponent("Olá! Aqui é da MonitorIA. Recebemos sua solicitação de conexão em nuvem e gostaríamos de combinar os próximos passos.")}`}>
                          WhatsApp: {whatsappByRequest.get(row.id)}
                        </a>
                      ) : <small>WhatsApp não informado</small>}
                      <small className={styles.identifier}>Pedido: {row.id}</small>
                    </td>
                    <td><strong>{row.mode === "vms_assisted" ? "VMS" : "Nuvem"}</strong><small>{(row.resolved_protocol ?? row.protocol).toUpperCase()}</small></td>
                    <td><span className={styles.state}>{cloudOperatorStateLabel(row.state)}</span><small>Revisão {row.revision}</small></td>
                    <td>
                      <strong>{row.camera_id ? "Câmera vinculada" : "Câmera pendente"}</strong>
                      <small>{row.agent_id ? "Agent vinculado" : "Agent pendente"}</small>
                    </td>
                    <td>{dateLabel(row.updated_at)}</td>
                    <td>
                      <OperatorActions
                        provisionerEnabled={provisionerEnabled}
                        rtspEnabled={provisionerEnabled && process.env.MONITORIA_CLOUD_RTSP_ENABLED === "true"}
                        row={{ id: row.id, state: row.state, protocol: row.resolved_protocol ?? row.protocol, mode: row.mode, revision: row.revision, agentId: row.agent_id, cameraId: row.camera_id }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <p className={styles.note}>A indicação “Conexão pronta” reflete o estado do pedido, não confirma plano ativo nem monitoramento contínuo. A VM só executa a allowlist fechada de operações; instalações protegidas (piloto Potengi) aceitam apenas verificação.</p>
    </main>
  );
}
